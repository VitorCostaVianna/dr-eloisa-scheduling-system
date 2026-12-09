import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import type {
  RejectBatchResponse,
  RejectRequest,
} from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentEvents,
  type AppointmentRejected,
} from '../contracts/appointment-events';
import {
  assertCanReject,
  assertNewStartNotInPast,
  openRequestStartBound,
} from '../domain/appointment-rules';
import { normalizeNotes } from '../domain/contact-edit';
import {
  AppointmentRepository,
  type AppointmentRecord,
} from '../infra/appointment.repository';
import {
  PatientRepository,
  type PatientRecord,
} from '../infra/patient.repository';
import { ProcedureRepository } from '../infra/procedure.repository';
import type { AppointmentView } from './direct-booking.service';

const TX_OPTIONS = { timeout: 10_000, maxWait: 10_000 } as const;

interface Outcome {
  appointment: AppointmentRecord;
  /** Lidos dentro da tx para montar a view sem I/O que possa falhar depois do commit. */
  patient: PatientRecord;
  procedureName: string | null;
  auditEventId: string;
}

@Injectable()
export class RejectAppointmentService {
  private readonly logger = new Logger(RejectAppointmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRepository,
    private readonly patients: PatientRepository,
    private readonly procedures: ProcedureRepository,
    private readonly events: EventEmitter2,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** T4 (RN-21, RN-26): PENDING aberto → REJECTED; libera o horário. */
  async reject(
    professionalId: string,
    id: string,
    req: RejectRequest,
  ): Promise<AppointmentView> {
    const now = this.clock.now();
    const outcome = await this.prisma.$transaction(
      (tx) => this.apply(tx, professionalId, id, req, now),
      TX_OPTIONS,
    );
    const { appointment, patient, procedureName, auditEventId } = outcome;
    // Só depois do commit; nada que possa falhar fica entre o commit e o evento.
    await this.emitRejected(appointment.id, auditEventId, now);
    return { appointment, patient, procedureName, now };
  }

  /** T4 por id, cada um na sua transação; sem justificativa nem sugestão. */
  async rejectBatch(
    professionalId: string,
    ids: string[],
  ): Promise<RejectBatchResponse> {
    const response: RejectBatchResponse = { rejected: [], skipped: [] };
    for (const id of new Set(ids)) {
      try {
        await this.reject(professionalId, id, {});
        response.rejected.push(id);
      } catch (err) {
        // Só recusa de regra vira "pulado"; falha de infraestrutura sobe (reenviar é seguro).
        if (!(err instanceof DomainError)) throw err;
        response.skipped.push({ id, code: err.code });
      }
    }
    return response;
  }

  private async apply(
    tx: Prisma.TransactionClient,
    professionalId: string,
    id: string,
    req: RejectRequest,
    now: Date,
  ): Promise<Outcome> {
    // Lock de linha: o "antes" da guarda é o estado confirmado (arquitetura §2.8).
    await this.appointments.lockById(tx, professionalId, id);
    const a = await this.appointments.findById(tx, professionalId, id);
    if (!a) throw new DomainError('NOT_FOUND');
    assertCanReject(a, now);

    // RN-21: a sugestão é só informativa; basta ser futura.
    const suggestedStartAt = req.suggestedStartAt
      ? new Date(req.suggestedStartAt)
      : null;
    if (suggestedStartAt) assertNewStartNotInPast(suggestedStartAt, now);

    const patient = await this.patients.findById(tx, a.patientId);
    if (!patient) throw new DomainError('NOT_FOUND');
    const procedure = a.serviceId
      ? await this.procedures.findOne(professionalId, a.serviceId, tx)
      : null;

    const result = await this.appointments.transition(tx, {
      professionalId,
      id,
      from: ['PENDING'],
      startAt: openRequestStartBound(a, now),
      data: {
        status: 'REJECTED',
        rejectionMessage: normalizeNotes(req.rejectionMessage),
        suggestedStartAt,
        closedAt: now,
      },
      event: { type: 'REJECTED', actor: 'DENTIST', toStatus: 'REJECTED' },
    });
    if (!result.ok) {
      if (!result.current) throw new DomainError('NOT_FOUND');
      assertCanReject(result.current, now);
      throw new DomainError('INVALID_STATE', {
        currentStatus: result.current.status,
      });
    }
    return {
      appointment: { ...a, status: 'REJECTED', closedAt: now },
      patient,
      procedureName: procedure?.name ?? null,
      auditEventId: result.auditEventId,
    };
  }

  private async emitRejected(
    appointmentId: string,
    auditEventId: string,
    now: Date,
  ): Promise<void> {
    const payload: AppointmentRejected = {
      appointmentId,
      auditEventId,
      occurredAt: now.toISOString(),
      actor: 'DENTIST',
    };
    try {
      await this.events.emitAsync(AppointmentEvents.Rejected, payload);
    } catch (err) {
      // A recusa já foi gravada: falha de listener não a desfaz.
      this.logger.error({
        event: 'appointment.rejected.listener_failed',
        appointmentId,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
