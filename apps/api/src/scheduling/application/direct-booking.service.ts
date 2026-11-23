import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import {
  EMAIL_MAX,
  NAME_MAX,
  NAME_MIN,
  NOTES_MAX,
  type CreateAppointmentRequest,
} from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { lockSchedule } from '../../common/prisma/advisory-lock';
import {
  isOverlapViolation,
  isUniqueViolation,
} from '../../common/prisma/prisma-errors';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentEvents,
  type AppointmentConfirmed,
} from '../contracts/appointment-events';
import {
  assertNewStartNotInPast,
  validateManualDuration,
} from '../domain/appointment-rules';
import { generateCancellationToken } from '../domain/cancellation-token';
import {
  normalizeEmail,
  normalizeName,
  normalizeNotes,
} from '../domain/contact-edit';
import { addMinutes } from '../domain/intervals';
import { normalizeBrPhone } from '../domain/phone';
import { resolveDurationMinutes } from '../domain/procedure-rules';
import {
  AppointmentRepository,
  type AppointmentRecord,
  type Db,
} from '../infra/appointment.repository';
import {
  PatientRepository,
  type PatientRecord,
} from '../infra/patient.repository';
import { ProcedureRepository } from '../infra/procedure.repository';

// maxWait: espera por uma conexão do pool (igual ao pool_timeout=10 do DATABASE_URL).
// timeout: cobre a espera pelo lock da agenda + o trabalho da transação (padrão do Prisma: 5 s).
const TX_OPTIONS = { timeout: 10_000, maxWait: 10_000 } as const;

/** Conteúdo já normalizado: base do "mesmo conteúdo" da idempotência (arquitetura §2.7). */
interface BookingInput {
  idempotencyKey: string;
  startAt: Date;
  endAt: Date;
  serviceId: string | null;
  phone: string;
  name: string;
  email: string | null;
  notes: string | null;
  notifyPatient: boolean;
}

/** Resultado do caso de uso; o controller o molda em DTO (application/ não importa http/). */
export interface AppointmentView {
  appointment: AppointmentRecord;
  patient: PatientRecord;
  procedureName: string | null;
  /** Única leitura do Clock do caso de uso; base do `allowedActions`. */
  now: Date;
}

/** `endAt` nulo: duração indeterminável (procedimento indisponível e sem duração informada). */
type ReplayInput = Omit<BookingInput, 'endAt'> & { endAt: Date | null };

interface Booked {
  appointment: AppointmentRecord;
  patient: PatientRecord;
  /** Preenchido só quando esta chamada criou o agendamento (repetição não emite evento). */
  auditEventId: string | null;
}

@Injectable()
export class DirectBookingService {
  private readonly logger = new Logger(DirectBookingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRepository,
    private readonly patients: PatientRepository,
    private readonly procedures: ProcedureRepository,
    private readonly events: EventEmitter2,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async create(
    professionalId: string,
    req: CreateAppointmentRequest,
  ): Promise<AppointmentView> {
    // 1–2: normaliza e resolve a duração
    const contact = this.normalizeContact(req);
    const procedure = req.serviceId
      ? await this.procedures.findOne(professionalId, req.serviceId)
      : null;
    const procedureUsable = !req.serviceId || procedure?.active === true;
    const duration =
      req.durationMinutes ??
      (procedureUsable ? resolveDurationMinutes(procedure) : null);
    if (duration !== null) validateManualDuration(duration);

    const now = this.clock.now();
    const startAt = new Date(req.startAt);
    const base = {
      idempotencyKey: req.idempotencyKey,
      startAt,
      serviceId: req.serviceId ?? null,
      ...contact,
      notifyPatient: req.notifyPatient,
    };
    const procedureName = procedure?.name ?? null;

    // 4: repetição (RN-17) vem antes das checagens que dependem do estado atual
    // (passado, procedimento desativado): a repetição devolve o original.
    const replayed = await this.replay(this.prisma, professionalId, {
      ...base,
      endAt: duration === null ? null : addMinutes(startAt, duration),
    });
    if (replayed) {
      return {
        appointment: replayed.appointment,
        patient: replayed.patient,
        procedureName,
        now,
      };
    }

    // 3
    if (!procedureUsable || duration === null) {
      throw new DomainError('PROCEDURE_INACTIVE');
    }
    assertNewStartNotInPast(startAt, now);

    const input: BookingInput = {
      ...base,
      endAt: addMinutes(startAt, duration),
    };
    const booked = await this.book(professionalId, input, now);
    // 7: só depois do commit
    if (booked.auditEventId !== null) {
      await this.emitConfirmed(booked.appointment.id, booked.auditEventId, {
        input,
        now,
      });
    }
    return {
      appointment: booked.appointment,
      patient: booked.patient,
      procedureName,
      now,
    };
  }

  private normalizeContact(
    req: CreateAppointmentRequest,
  ): Pick<BookingInput, 'phone' | 'name' | 'email' | 'notes'> {
    const phone = normalizeBrPhone(req.phone);
    if (phone === null) throw this.invalid('phone');
    const name = normalizeName(req.name);
    if (name.length < NAME_MIN || name.length > NAME_MAX) {
      throw this.invalid('name');
    }
    const email = normalizeEmail(req.email);
    if (email !== null && email.length > EMAIL_MAX) throw this.invalid('email');
    const notes = normalizeNotes(req.notes);
    if (notes !== null && notes.length > NOTES_MAX) throw this.invalid('notes');
    return { phone, name, email, notes };
  }

  private invalid(field: string): DomainError {
    return new DomainError('VALIDATION_FAILED', { fields: [field] });
  }

  /** Passos 5–6. Repete uma vez se perder a corrida no cadastro do paciente. */
  private async book(
    professionalId: string,
    input: BookingInput,
    now: Date,
  ): Promise<Booked> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(
          (tx) => this.insert(tx, professionalId, input, now),
          TX_OPTIONS,
        );
      } catch (err) {
        // 6: tratado fora da tx, depois do rollback
        if (isOverlapViolation(err)) {
          throw await this.overlapError(professionalId, input);
        }
        if (isUniqueViolation(err, 'idempotencyKey')) {
          const winner = await this.replay(this.prisma, professionalId, input);
          if (winner) return winner;
        }
        if (attempt === 1 && isUniqueViolation(err, 'phone')) continue;
        throw err;
      }
    }
  }

  /** 5 */
  private async insert(
    tx: Prisma.TransactionClient,
    professionalId: string,
    input: BookingInput,
    now: Date,
  ): Promise<Booked> {
    await lockSchedule(tx, professionalId);
    // Quem esperou o lock pode estar repetindo a chave de quem acabou de gravar.
    const replayed = await this.replay(tx, professionalId, input);
    if (replayed) return replayed;

    const patient =
      (await this.patients.findByPhone(tx, input.phone)) ??
      (await this.patients.create(tx, {
        name: input.name,
        phone: input.phone,
        email: input.email,
      }));
    const appointment = await this.appointments.insertConfirmedDirect(tx, {
      professionalId,
      patientId: patient.id,
      serviceId: input.serviceId,
      startAt: input.startAt,
      endAt: input.endAt,
      contactName: input.name,
      contactEmail: input.email,
      notes: input.notes,
      cancellationToken: input.email ? generateCancellationToken() : null,
      idempotencyKey: input.idempotencyKey,
      now,
    });
    const audit = await this.appointments.recordEvent(tx, {
      appointmentId: appointment.id,
      type: 'CONFIRMED',
      actor: 'DENTIST',
      fromStatus: null,
      toStatus: 'CONFIRMED',
      toStartAt: input.startAt,
      toEndAt: input.endAt,
    });
    return { appointment, patient, auditEventId: audit.id };
  }

  /** Mesma chave: mesmo conteúdo devolve o existente; conteúdo diferente é IDEMPOTENCY_KEY_REUSED. */
  private async replay(
    db: Db,
    professionalId: string,
    input: ReplayInput,
  ): Promise<Booked | null> {
    const found = await this.appointments.findByIdempotencyKey(
      db,
      professionalId,
      input.idempotencyKey,
    );
    if (!found) return null;
    const same =
      found.startAt.getTime() === input.startAt.getTime() &&
      (input.endAt === null ||
        found.endAt.getTime() === input.endAt.getTime()) &&
      found.serviceId === input.serviceId &&
      found.patientPhone === input.phone &&
      found.contactName === input.name &&
      found.contactEmail === input.email &&
      found.notes === input.notes;
    if (!same) throw new DomainError('IDEMPOTENCY_KEY_REUSED');
    const patient = await this.patients.findByPhone(db, found.patientPhone);
    if (!patient) throw new Error('Paciente do agendamento não encontrado');
    return { appointment: found, patient, auditEventId: null };
  }

  private async overlapError(
    professionalId: string,
    input: BookingInput,
  ): Promise<DomainError> {
    const conflicts = await this.appointments.findOccupyingIn(
      this.prisma,
      professionalId,
      input.startAt,
      input.endAt,
    );
    // RN-33: horário e nome, só para a dentista autenticada (exceção do CLAUDE.md §4.1).
    return new DomainError('APPOINTMENT_OVERLAP', {
      conflicts: conflicts.map((c) => ({
        id: c.id,
        startAt: c.startAt.toISOString(),
        endAt: c.endAt.toISOString(),
        patientName: c.contactName,
        status: c.status,
      })),
    });
  }

  private async emitConfirmed(
    appointmentId: string,
    auditEventId: string,
    ctx: { input: BookingInput; now: Date },
  ): Promise<void> {
    const payload: AppointmentConfirmed = {
      appointmentId,
      auditEventId,
      occurredAt: ctx.now.toISOString(),
      actor: 'DENTIST',
      via: 'DIRECT',
      notifyPatient: ctx.input.notifyPatient && ctx.input.email !== null,
    };
    try {
      await this.events.emitAsync(AppointmentEvents.Confirmed, payload);
    } catch (err) {
      // O agendamento já foi gravado: falha de listener não desfaz a marcação.
      this.logger.error({
        event: 'appointment.confirmed.listener_failed',
        appointmentId,
        // Só o nome: a message de um listener pode conter dado pessoal.
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
