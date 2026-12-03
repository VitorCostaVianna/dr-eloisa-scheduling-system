import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import type { RescheduleAppointmentRequest } from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { lockSchedule } from '../../common/prisma/advisory-lock';
import { isOverlapViolation } from '../../common/prisma/prisma-errors';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentEvents,
  type AppointmentRescheduled,
} from '../contracts/appointment-events';
import {
  assertCanReschedule,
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
  /** Só preenchido quando esta chamada gravou a mudança (sem mudança não há evento). */
  applied: {
    auditEventId: string;
    from: { startAt: Date; endAt: Date };
  } | null;
}

@Injectable()
export class RescheduleAppointmentService {
  private readonly logger = new Logger(RescheduleAppointmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRepository,
    private readonly patients: PatientRepository,
    private readonly procedures: ProcedureRepository,
    private readonly events: EventEmitter2,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async reschedule(
    professionalId: string,
    id: string,
    req: RescheduleAppointmentRequest,
  ): Promise<AppointmentView> {
    const now = this.clock.now();
    validateManualDuration(req.durationMinutes);
    const startAt = new Date(req.startAt);
    const endAt = addMinutes(startAt, req.durationMinutes);

    let outcome: Outcome;
    try {
      outcome = await this.prisma.$transaction(
        (tx) =>
          this.apply(tx, professionalId, id, { req, startAt, endAt, now }),
        TX_OPTIONS,
      );
    } catch (err) {
      // Tratado fora da tx, depois do rollback.
      if (isOverlapViolation(err)) {
        throw await this.overlapError(professionalId, id, startAt, endAt);
      }
      throw err;
    }

    const { appointment, applied, patient, procedureName } = outcome;

    // Só depois do commit; nada que possa falhar fica entre o commit e o evento.
    if (applied) {
      await this.emitRescheduled(appointment, applied, req.notifyPatient, now);
    }
    return { appointment, patient, procedureName, now };
  }

  private async apply(
    tx: Prisma.TransactionClient,
    professionalId: string,
    id: string,
    ctx: {
      req: RescheduleAppointmentRequest;
      startAt: Date;
      endAt: Date;
      now: Date;
    },
  ): Promise<Outcome> {
    const { req, startAt, endAt, now } = ctx;
    // Primeira instrução: a remarcação muda a ocupação, então entra na mesma fila de marcação e
    // bloqueio. Sem isso, ela e o bloqueio da RN-43 podem fechar um ciclo (40P01, arquitetura §2.8).
    await lockSchedule(tx, professionalId);
    // Lock da linha antes da leitura: cancelar e editar contato não pegam o lock da agenda, e o
    // "antes" da guarda e do evento tem de ser o estado confirmado (arquitetura §2.8).
    await this.appointments.lockById(tx, professionalId, id);
    const a = await this.appointments.findById(tx, professionalId, id);
    if (!a) throw new DomainError('NOT_FOUND');
    assertCanReschedule(a, startAt, now);

    const serviceId = req.serviceId === undefined ? a.serviceId : req.serviceId;
    const procedure = serviceId
      ? await this.procedures.findOne(professionalId, serviceId, tx)
      : null;
    if (serviceId !== null && serviceId !== a.serviceId && !procedure?.active) {
      throw new DomainError('PROCEDURE_INACTIVE');
    }
    // Paciente removido pelo expurgo: o agendamento também já não existe (spec 9.2).
    const patient = await this.patients.findById(tx, a.patientId);
    if (!patient) throw new DomainError('NOT_FOUND');
    const procedureName = procedure?.name ?? null;

    if (
      a.startAt.getTime() === startAt.getTime() &&
      a.endAt.getTime() === endAt.getTime() &&
      a.serviceId === serviceId
    ) {
      return { appointment: a, patient, procedureName, applied: null };
    }

    const result = await this.appointments.transition(tx, {
      professionalId,
      id,
      from: ['CONFIRMED'],
      startAt: { gt: now },
      data: { startAt, endAt, serviceId },
      event: {
        type: 'RESCHEDULED',
        actor: 'DENTIST',
        toStatus: 'CONFIRMED',
        fromStartAt: a.startAt,
        fromEndAt: a.endAt,
        toStartAt: startAt,
        toEndAt: endAt,
      },
    });
    if (!result.ok) {
      // Com a linha travada isso não deveria ocorrer; reaplica as guardas por segurança.
      if (!result.current) throw new DomainError('NOT_FOUND');
      assertCanReschedule(result.current, startAt, now);
      throw new DomainError('INVALID_STATE', {
        currentStatus: result.current.status,
      });
    }
    return {
      appointment: { ...a, startAt, endAt, serviceId },
      patient,
      procedureName,
      applied: {
        auditEventId: result.auditEventId,
        from: { startAt: a.startAt, endAt: a.endAt },
      },
    };
  }

  private async overlapError(
    professionalId: string,
    id: string,
    startAt: Date,
    endAt: Date,
  ): Promise<DomainError> {
    const conflicts = await this.appointments.findOccupyingIn(
      this.prisma,
      professionalId,
      startAt,
      endAt,
      id,
    );
    return new DomainError('APPOINTMENT_OVERLAP', {
      conflicts: conflicts.map(toConflictDto),
    });
  }

  private async emitRescheduled(
    appointment: AppointmentRecord,
    applied: NonNullable<Outcome['applied']>,
    notifyPatient: boolean,
    now: Date,
  ): Promise<void> {
    const payload: AppointmentRescheduled = {
      appointmentId: appointment.id,
      auditEventId: applied.auditEventId,
      occurredAt: now.toISOString(),
      actor: 'DENTIST',
      from: {
        startAt: applied.from.startAt.toISOString(),
        endAt: applied.from.endAt.toISOString(),
      },
      to: {
        startAt: appointment.startAt.toISOString(),
        endAt: appointment.endAt.toISOString(),
      },
      notifyPatient: notifyPatient && appointment.contactEmail !== null,
    };
    try {
      await this.events.emitAsync(AppointmentEvents.Rescheduled, payload);
    } catch (err) {
      // A remarcação já foi gravada: falha de listener não a desfaz.
      this.logger.error({
        event: 'appointment.rescheduled.listener_failed',
        appointmentId: appointment.id,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
