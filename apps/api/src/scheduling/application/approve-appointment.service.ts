import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import type { ApproveRequest } from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { lockSchedule } from '../../common/prisma/advisory-lock';
import { isOverlapViolation } from '../../common/prisma/prisma-errors';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentEvents,
  type AppointmentConfirmed,
} from '../contracts/appointment-events';
import {
  assertCanApprove,
  openRequestStartBound,
  validateManualDuration,
} from '../domain/appointment-rules';
import { addMinutes } from '../domain/intervals';
import {
  AppointmentRepository,
  type AppointmentRecord,
} from '../infra/appointment.repository';
import {
  PatientRepository,
  type PatientRecord,
} from '../infra/patient.repository';
import { ProcedureRepository } from '../infra/procedure.repository';
import { toConflictDto } from './conflict-dto';
import type { AppointmentView } from './direct-booking.service';

// maxWait: espera por uma conexão do pool (igual ao pool_timeout=10 do DATABASE_URL).
// timeout: cobre a espera pelo lock da agenda + o trabalho da transação (padrão do Prisma: 5 s).
const TX_OPTIONS = { timeout: 10_000, maxWait: 10_000 } as const;

interface Outcome {
  appointment: AppointmentRecord;
  /** Lidos dentro da tx para montar a view sem I/O que possa falhar depois do commit. */
  patient: PatientRecord;
  procedureName: string | null;
  auditEventId: string;
}

@Injectable()
export class ApproveAppointmentService {
  private readonly logger = new Logger(ApproveAppointmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRepository,
    private readonly patients: PatientRepository,
    private readonly procedures: ProcedureRepository,
    private readonly events: EventEmitter2,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** T3 (RN-20, RN-26): PENDING aberto → CONFIRMED; o início não muda. */
  async approve(
    professionalId: string,
    id: string,
    req: ApproveRequest,
  ): Promise<AppointmentView> {
    const now = this.clock.now();
    if (req.durationMinutes !== undefined) {
      validateManualDuration(req.durationMinutes);
    }

    // A constraint aborta a tx: o intervalo tentado sai daqui para a lista de conflitos.
    let attempted: { startAt: Date; endAt: Date } | undefined;
    let outcome: Outcome;
    try {
      outcome = await this.prisma.$transaction(
        (tx) =>
          this.apply(tx, professionalId, id, {
            req,
            now,
            onAttempt: (interval) => (attempted = interval),
          }),
        TX_OPTIONS,
      );
    } catch (err) {
      // Tratado fora da tx, depois do rollback.
      if (attempted && isOverlapViolation(err)) {
        throw await this.overlapError(professionalId, id, attempted);
      }
      throw err;
    }

    const { appointment, patient, procedureName, auditEventId } = outcome;
    // Só depois do commit; nada que possa falhar fica entre o commit e o evento.
    await this.emitConfirmed(appointment, auditEventId, now);
    return { appointment, patient, procedureName, now };
  }

  private async apply(
    tx: Prisma.TransactionClient,
    professionalId: string,
    id: string,
    ctx: {
      req: ApproveRequest;
      now: Date;
      onAttempt: (interval: { startAt: Date; endAt: Date }) => void;
    },
  ): Promise<Outcome> {
    const { req, now } = ctx;
    // Primeira instrução: a aprovação pode aumentar a ocupação (RN-20), então entra na mesma fila
    // de marcação, remarcação e bloqueio. Sem isso há ciclo na constraint (40P01, ADR 025 emenda).
    await lockSchedule(tx, professionalId);
    // Lock da linha antes da leitura: recusar e editar contato não pegam o lock da agenda, e o
    // "antes" da guarda e do evento tem de ser o estado confirmado (arquitetura §2.8).
    await this.appointments.lockById(tx, professionalId, id);
    const a = await this.appointments.findById(tx, professionalId, id);
    if (!a) throw new DomainError('NOT_FOUND');
    assertCanApprove(a, now);

    const serviceId = req.serviceId ?? a.serviceId;
    const changed = serviceId !== a.serviceId;
    const procedure = serviceId
      ? await this.procedures.findOne(professionalId, serviceId, tx)
      : null;
    // Manter um procedimento desativado depois do pedido vale; trocar para um não vale.
    if (changed && !procedure?.active) {
      throw new DomainError('PROCEDURE_INACTIVE');
    }
    // RN-20: informada > a do novo procedimento > a atual.
    const endAt =
      req.durationMinutes !== undefined
        ? addMinutes(a.startAt, req.durationMinutes)
        : changed && procedure
          ? addMinutes(a.startAt, procedure.durationMinutes)
          : a.endAt;
    // Paciente removido pelo expurgo: o agendamento também já não existe (spec 9.2).
    const patient = await this.patients.findById(tx, a.patientId);
    if (!patient) throw new DomainError('NOT_FOUND');

    ctx.onAttempt({ startAt: a.startAt, endAt });
    const result = await this.appointments.transition(tx, {
      professionalId,
      id,
      from: ['PENDING'],
      startAt: openRequestStartBound(a, now),
      data: { status: 'CONFIRMED', serviceId, endAt, confirmedAt: now },
      event: {
        type: 'CONFIRMED',
        actor: 'DENTIST',
        toStatus: 'CONFIRMED',
        fromStartAt: a.startAt,
        fromEndAt: a.endAt,
        toStartAt: a.startAt,
        toEndAt: endAt,
      },
    });
    if (!result.ok) {
      if (!result.current) throw new DomainError('NOT_FOUND');
      assertCanApprove(result.current, now);
      throw new DomainError('INVALID_STATE', {
        currentStatus: result.current.status,
      });
    }
    return {
      appointment: {
        ...a,
        status: 'CONFIRMED',
        serviceId,
        endAt,
        confirmedAt: now,
      },
      patient,
      procedureName: procedure?.name ?? null,
      auditEventId: result.auditEventId,
    };
  }

  private async overlapError(
    professionalId: string,
    id: string,
    interval: { startAt: Date; endAt: Date },
  ): Promise<DomainError> {
    const conflicts = await this.appointments.findOccupyingIn(
      this.prisma,
      professionalId,
      interval.startAt,
      interval.endAt,
      id,
    );
    return new DomainError('APPOINTMENT_OVERLAP', {
      conflicts: conflicts.map(toConflictDto),
    });
  }

  private async emitConfirmed(
    appointment: AppointmentRecord,
    auditEventId: string,
    now: Date,
  ): Promise<void> {
    const payload: AppointmentConfirmed = {
      appointmentId: appointment.id,
      auditEventId,
      occurredAt: now.toISOString(),
      actor: 'DENTIST',
      via: 'APPROVAL',
      // Na aprovação não há caixa "avisar": só não avisa quem ficou sem e-mail (RN-38).
      notifyPatient: appointment.contactEmail !== null,
    };
    try {
      await this.events.emitAsync(AppointmentEvents.Confirmed, payload);
    } catch (err) {
      // A aprovação já foi gravada: falha de listener não a desfaz.
      this.logger.error({
        event: 'appointment.confirmed.listener_failed',
        appointmentId: appointment.id,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
