import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { DomainError } from '../../common/errors/domain-error';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import { assertCanMarkOutcome } from '../domain/appointment-rules';
import { AppointmentRepository } from '../infra/appointment.repository';
import { PatientRepository } from '../infra/patient.repository';
import { ProcedureRepository } from '../infra/procedure.repository';
import type { AppointmentView } from './direct-booking.service';

const TX_OPTIONS = { timeout: 10_000, maxWait: 10_000 } as const;

type Outcome = 'COMPLETED' | 'NO_SHOW';

@Injectable()
export class MarkAppointmentOutcomeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRepository,
    private readonly patients: PatientRepository,
    private readonly procedures: ProcedureRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** T12: marca concluído (só depois do início). Sem evento de domínio. */
  complete(professionalId: string, id: string): Promise<AppointmentView> {
    return this.mark(professionalId, id, 'COMPLETED');
  }

  /** T12: marca falta (só depois do início). Sem evento de domínio. */
  noShow(professionalId: string, id: string): Promise<AppointmentView> {
    return this.mark(professionalId, id, 'NO_SHOW');
  }

  private mark(
    professionalId: string,
    id: string,
    to: Outcome,
  ): Promise<AppointmentView> {
    const now = this.clock.now();
    return this.prisma.$transaction(
      (tx) => this.apply(tx, professionalId, id, to, now),
      TX_OPTIONS,
    );
  }

  private async apply(
    tx: Prisma.TransactionClient,
    professionalId: string,
    id: string,
    to: Outcome,
    now: Date,
  ): Promise<AppointmentView> {
    // closedAt não é preenchido: ele marca o fim por cancelamento/expiração/recusa.
    const result = await this.appointments.transition(tx, {
      professionalId,
      id,
      from: ['CONFIRMED'],
      startAt: { lte: now },
      data: { status: to },
      event: { type: to, actor: 'DENTIST', toStatus: to },
    });
    if (!result.ok) {
      if (!result.current) throw new DomainError('NOT_FOUND');
      assertCanMarkOutcome(result.current, now);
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
    };
  }
}
