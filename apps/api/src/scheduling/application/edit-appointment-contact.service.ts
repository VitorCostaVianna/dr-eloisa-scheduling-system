import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import {
  NAME_MAX,
  NAME_MIN,
  type EditContactRequest,
} from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentEvents,
  type AppointmentContactUpdated,
} from '../contracts/appointment-events';
import {
  assertCanEditContact,
  openRequestStartBound,
} from '../domain/appointment-rules';
import { generateCancellationToken } from '../domain/cancellation-token';
import {
  normalizeEmail,
  normalizeName,
  normalizeNotes,
  tokenEffect,
} from '../domain/contact-edit';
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
  /** Só preenchido quando esta chamada gravou a mudança (sem mudança não há evento). */
  auditEventId: string | null;
}

@Injectable()
export class EditAppointmentContactService {
  private readonly logger = new Logger(EditAppointmentContactService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRepository,
    private readonly patients: PatientRepository,
    private readonly procedures: ProcedureRepository,
    private readonly events: EventEmitter2,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * T13 (RN-11, RN-38): edita nome, e-mail e observação de um CONFIRMED futuro ou de um
   * PENDING dentro do prazo (RN-26); o Patient não muda.
   */
  async editContact(
    professionalId: string,
    id: string,
    req: EditContactRequest,
  ): Promise<AppointmentView> {
    const now = this.clock.now();
    const name =
      req.contactName === undefined
        ? undefined
        : normalizeName(req.contactName);
    // A borda vê o texto cru; o limite vale depois do trim (RN-11).
    if (
      name !== undefined &&
      (name.length < NAME_MIN || name.length > NAME_MAX)
    ) {
      throw new DomainError('VALIDATION_FAILED', { fields: ['contactName'] });
    }

    const outcome = await this.prisma.$transaction(
      (tx) => this.apply(tx, professionalId, id, { req, name, now }),
      TX_OPTIONS,
    );

    const { appointment, auditEventId, patient, procedureName } = outcome;
    // Só depois do commit; nada que possa falhar fica entre o commit e o evento.
    if (auditEventId) {
      await this.emitContactUpdated(appointment, auditEventId, now);
    }
    return { appointment, patient, procedureName, now };
  }

  private async apply(
    tx: Prisma.TransactionClient,
    professionalId: string,
    id: string,
    ctx: { req: EditContactRequest; name: string | undefined; now: Date },
  ): Promise<Outcome> {
    const { req, name, now } = ctx;
    // Lock de linha (RN-52): evita atualização perdida e token incoerente.
    await this.appointments.lockById(tx, professionalId, id);
    const a = await this.appointments.findById(tx, professionalId, id);
    if (!a) throw new DomainError('NOT_FOUND');
    assertCanEditContact(a, now);

    const procedure = a.serviceId
      ? await this.procedures.findOne(professionalId, a.serviceId, tx)
      : null;
    // Paciente removido pelo expurgo: o agendamento também já não existe (spec 9.2).
    const patient = await this.patients.findById(tx, a.patientId);
    if (!patient) throw new DomainError('NOT_FOUND');
    const procedureName = procedure?.name ?? null;

    const contactName = name ?? a.contactName;
    const contactEmail =
      req.contactEmail === undefined
        ? a.contactEmail
        : normalizeEmail(req.contactEmail);
    const notes = req.notes === undefined ? a.notes : normalizeNotes(req.notes);

    if (
      contactName === a.contactName &&
      contactEmail === a.contactEmail &&
      notes === a.notes
    ) {
      return { appointment: a, patient, procedureName, auditEventId: null };
    }

    const effect = tokenEffect(a.contactEmail, contactEmail);
    const cancellationToken =
      effect === 'GENERATE' || effect === 'ROTATE'
        ? generateCancellationToken()
        : effect === 'CLEAR'
          ? null
          : a.cancellationToken;

    // A guarda acima só deixa passar CONFIRMED ou PENDING aberto; editar não muda o status.
    const pending = a.status === 'PENDING';
    const status = pending ? 'PENDING' : 'CONFIRMED';
    const result = await this.appointments.transition(tx, {
      professionalId,
      id,
      from: [status],
      startAt: pending ? openRequestStartBound(a, now) : { gt: now },
      data: {
        contactName,
        contactEmail,
        notes,
        ...(effect === 'KEEP' ? {} : { cancellationToken }),
      },
      event: {
        type: 'CONTACT_UPDATED',
        actor: 'DENTIST',
        toStatus: status,
      },
    });
    if (!result.ok) {
      // Defesa em profundidade: com o lock de linha não deve ocorrer.
      if (!result.current) throw new DomainError('NOT_FOUND');
      assertCanEditContact(result.current, now);
      throw new DomainError('INVALID_STATE', {
        currentStatus: result.current.status,
      });
    }
    return {
      appointment: {
        ...a,
        contactName,
        contactEmail,
        notes,
        cancellationToken,
      },
      patient,
      procedureName,
      auditEventId: result.auditEventId,
    };
  }

  private async emitContactUpdated(
    appointment: AppointmentRecord,
    auditEventId: string,
    now: Date,
  ): Promise<void> {
    const payload: AppointmentContactUpdated = {
      appointmentId: appointment.id,
      auditEventId,
      occurredAt: now.toISOString(),
      actor: 'DENTIST',
    };
    try {
      await this.events.emitAsync(AppointmentEvents.ContactUpdated, payload);
    } catch (err) {
      // A edição já foi gravada: falha de listener não a desfaz.
      this.logger.error({
        event: 'appointment.contact_updated.listener_failed',
        appointmentId: appointment.id,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
