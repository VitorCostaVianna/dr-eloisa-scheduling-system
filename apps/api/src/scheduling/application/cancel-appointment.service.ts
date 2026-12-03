import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import type { CancelAppointmentRequest } from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentEvents,
  type AppointmentCancelled,
} from '../contracts/appointment-events';
import { assertCanDentistCancel } from '../domain/appointment-rules';
import { AppointmentRepository } from '../infra/appointment.repository';
import { PatientRepository } from '../infra/patient.repository';
import { ProcedureRepository } from '../infra/procedure.repository';
import type { AppointmentView } from './direct-booking.service';

const TX_OPTIONS = { timeout: 10_000, maxWait: 10_000 } as const;

type Cancelled = AppointmentView & { auditEventId: string };

@Injectable()
export class CancelAppointmentService {
  private readonly logger = new Logger(CancelAppointmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRepository,
    private readonly patients: PatientRepository,
    private readonly procedures: ProcedureRepository,
    private readonly events: EventEmitter2,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** T11 (RN-37): dentista cancela agendamento confirmado que ainda não começou. */
  async cancel(
    professionalId: string,
    id: string,
    req: CancelAppointmentRequest,
  ): Promise<AppointmentView> {
    const now = this.clock.now();
    const out = await this.prisma.$transaction(
      (tx) => this.apply(tx, professionalId, id, now),
      TX_OPTIONS,
    );
    const { appointment, auditEventId } = out;
    // Só depois do commit.
    const payload: AppointmentCancelled = {
      appointmentId: appointment.id,
      auditEventId,
      occurredAt: now.toISOString(),
      actor: 'DENTIST',
      reason: 'DENTIST',
      previousStatus: 'CONFIRMED',
      notifyPatient: req.notifyPatient && appointment.contactEmail !== null,
    };
    try {
      await this.events.emitAsync(AppointmentEvents.Cancelled, payload);
    } catch (err) {
      // O cancelamento já foi gravado: falha de listener não o desfaz.
      this.logger.error({
        event: 'appointment.cancelled.listener_failed',
        appointmentId: appointment.id,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
    return {
      appointment,
      patient: out.patient,
      procedureName: out.procedureName,
      now,
    };
  }

  private async apply(
    tx: Prisma.TransactionClient,
    professionalId: string,
    id: string,
    now: Date,
  ): Promise<Cancelled> {
    // cancellationToken fica como está: o link do paciente passa a responder "já cancelado".
    const result = await this.appointments.transition(tx, {
      professionalId,
      id,
      from: ['CONFIRMED'],
      startAt: { gt: now },
      data: {
        status: 'CANCELLED',
        cancelledBy: 'DENTIST',
        cancelReason: 'DENTIST',
        cancelledAt: now,
        closedAt: now,
      },
      event: { type: 'CANCELLED', actor: 'DENTIST', toStatus: 'CANCELLED' },
    });
    if (!result.ok) {
      if (!result.current) throw new DomainError('NOT_FOUND');
      assertCanDentistCancel(result.current, now);
      throw new DomainError('INVALID_STATE', {
        currentStatus: result.current.status,
      });
    }
    const appointment = await this.appointments.findById(
      tx,
      professionalId,
      id,
    );
    if (!appointment) throw new DomainError('NOT_FOUND');
    const patient = await this.patients.findById(tx, appointment.patientId);
    if (!patient) throw new DomainError('NOT_FOUND');
    const procedure = appointment.serviceId
      ? await this.procedures.findOne(professionalId, appointment.serviceId, tx)
      : null;
    return {
      appointment,
      patient,
      procedureName: procedure?.name ?? null,
      now,
      auditEventId: result.auditEventId,
    };
  }
}
