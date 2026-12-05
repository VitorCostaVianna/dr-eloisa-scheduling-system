import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import {
  MAX_FUTURE_PENDING_PER_PHONE,
  NAME_MAX,
  NAME_MIN,
  type PublicBookingRequest,
  type PublicBookingResponse,
} from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { lockSchedule } from '../../common/prisma/advisory-lock';
import {
  isOverlapViolation,
  isUniqueViolation,
} from '../../common/prisma/prisma-errors';
import { CLOCK, type Clock } from '../../common/time/clock';
import {
  CLINIC_TIME_ZONE,
  isValidLocalDate,
  localDateOf,
} from '../../common/time/clinic-time';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentEvents,
  type AppointmentRequested,
} from '../contracts/appointment-events';
import { isOfferableStart } from '../domain/availability';
import { generateCancellationToken } from '../domain/cancellation-token';
import {
  normalizeEmail,
  normalizeName,
  normalizeNotes,
} from '../domain/contact-edit';
import { holidaysForDates } from '../domain/holidays';
import { addMinutes } from '../domain/intervals';
import { normalizeBrPhone } from '../domain/phone';
import { resolveDurationMinutes } from '../domain/procedure-rules';
import {
  AppointmentRepository,
  type Db,
} from '../infra/appointment.repository';
import {
  CAPTCHA_VERIFIER,
  type CaptchaVerifier,
} from '../infra/captcha/captcha-verifier';
import { HolidayOverrideRepository } from '../infra/holiday-override.repository';
import { PatientRepository } from '../infra/patient.repository';
import { ProcedureRepository } from '../infra/procedure.repository';
import { ScheduleRepository } from '../infra/schedule.repository';
import { ProfessionalContextService } from './professional-context.service';

/** O corpo validado na borda; o professionalId vem do `ProfessionalContextService`. */
export type PublicBookingInput = PublicBookingRequest;

// Mesmos valores da marcação direta: espera por conexão e pelo lock da agenda.
const TX_OPTIONS = { timeout: 10_000, maxWait: 10_000 } as const;

/** Conteúdo normalizado: base do "mesmo conteúdo" da idempotência (arquitetura §2.7). */
interface Request {
  idempotencyKey: string;
  startAt: Date;
  serviceId: string | null;
  phone: string;
  name: string;
  email: string;
  notes: string | null;
}

interface Booked {
  response: PublicBookingResponse;
  /** Preenchido só quando esta chamada criou o pedido (repetição não emite evento). */
  auditEventId: string | null;
}

function toResponse(a: {
  id: string;
  startAt: Date;
  endAt: Date;
  cancellationToken: string;
}): PublicBookingResponse {
  return {
    id: a.id,
    status: 'PENDING',
    startAt: a.startAt.toISOString(),
    endAt: a.endAt.toISOString(),
    cancellationToken: a.cancellationToken,
  };
}

/** T1: pedido pelo site. */
@Injectable()
export class PublicBookingService {
  private readonly logger = new Logger(PublicBookingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly context: ProfessionalContextService,
    private readonly appointments: AppointmentRepository,
    private readonly patients: PatientRepository,
    private readonly procedures: ProcedureRepository,
    private readonly schedule: ScheduleRepository,
    private readonly overrides: HolidayOverrideRepository,
    private readonly events: EventEmitter2,
    @Inject(CAPTCHA_VERIFIER) private readonly captcha: CaptchaVerifier,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Ordem fixa (RN-17): honeypot → chave → captcha → transação. */
  async create(input: PublicBookingInput): Promise<PublicBookingResponse> {
    if (input.website !== '') return this.decoy(input);

    const request = this.normalize(input);
    const professionalId = await this.context.forPublic();
    const replayed = await this.replay(this.prisma, professionalId, request);
    if (replayed) return replayed.response;

    // Fora da transação: nenhum I/O externo com o lock da agenda tomado.
    if (!(await this.captcha.verify(input.captchaToken))) {
      throw new DomainError('CAPTCHA_FAILED');
    }

    const now = this.clock.now();
    const booked = await this.book(professionalId, request, now);
    if (booked.auditEventId !== null) {
      await this.emitRequested(booked.response.id, booked.auditEventId, now);
    }
    return booked.response;
  }

  /** CA-3.23: sucesso falso, no formato do verdadeiro, sem tocar no banco. */
  private decoy(input: PublicBookingInput): PublicBookingResponse {
    const startAt = new Date(input.startAt);
    return toResponse({
      id: randomUUID(),
      startAt,
      endAt: addMinutes(startAt, resolveDurationMinutes(null)),
      cancellationToken: generateCancellationToken(),
    });
  }

  private normalize(input: PublicBookingInput): Request {
    const phone = normalizeBrPhone(input.phone);
    if (phone === null) throw this.invalid('phone');
    // A borda conta um par substituto como 1 caractere; aqui vale o `length` (RN-11).
    const name = normalizeName(input.name);
    if (name.length < NAME_MIN || name.length > NAME_MAX) {
      throw this.invalid('name');
    }
    const email = normalizeEmail(input.email);
    if (email === null) throw this.invalid('email');
    return {
      idempotencyKey: input.idempotencyKey,
      startAt: new Date(input.startAt),
      serviceId: input.serviceId ?? null,
      phone,
      name,
      email,
      notes: normalizeNotes(input.notes),
    };
  }

  private invalid(field: string): DomainError {
    return new DomainError('VALIDATION_FAILED', { fields: [field] });
  }

  /** Repete uma vez se perder a corrida no cadastro do paciente. */
  private async book(
    professionalId: string,
    request: Request,
    now: Date,
  ): Promise<Booked> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(
          (tx) => this.insert(tx, professionalId, request, now),
          TX_OPTIONS,
        );
      } catch (err) {
        // Tratado fora da tx, depois do rollback.
        const overlap = isOverlapViolation(err);
        if (overlap || isUniqueViolation(err, 'idempotencyKey')) {
          const winner = await this.replay(
            this.prisma,
            professionalId,
            request,
          );
          if (winner) return winner;
          if (overlap) throw new DomainError('SLOT_UNAVAILABLE');
        }
        if (attempt === 1 && isUniqueViolation(err, 'phone')) continue;
        throw err;
      }
    }
  }

  private async insert(
    tx: Prisma.TransactionClient,
    professionalId: string,
    request: Request,
    now: Date,
  ): Promise<Booked> {
    await lockSchedule(tx, professionalId);
    // Quem esperou o lock pode estar repetindo a chave de quem acabou de gravar.
    const replayed = await this.replay(tx, professionalId, request);
    if (replayed) return replayed;

    const endAt = await this.offerableEnd(tx, professionalId, request, now);
    const pending = await this.appointments.countFuturePending(
      tx,
      professionalId,
      request.phone,
      now,
    );
    if (pending >= MAX_FUTURE_PENDING_PER_PHONE) {
      throw new DomainError('BOOKING_NOT_ALLOWED');
    }

    // RN-15: telefone conhecido reaproveita o cadastro sem alterá-lo.
    const patient =
      (await this.patients.findByPhone(tx, request.phone)) ??
      (await this.patients.create(tx, {
        name: request.name,
        phone: request.phone,
        email: request.email,
      }));
    const cancellationToken = generateCancellationToken();
    const appointment = await this.appointments.insertPendingPublic(tx, {
      professionalId,
      patientId: patient.id,
      serviceId: request.serviceId,
      startAt: request.startAt,
      endAt,
      contactName: request.name,
      contactEmail: request.email,
      notes: request.notes,
      cancellationToken,
      idempotencyKey: request.idempotencyKey,
      now,
    });
    const audit = await this.appointments.recordEvent(tx, {
      appointmentId: appointment.id,
      type: 'REQUESTED',
      actor: 'PATIENT',
      fromStatus: null,
      toStatus: 'PENDING',
      toStartAt: appointment.startAt,
      toEndAt: appointment.endAt,
    });
    return {
      response: toResponse({ ...appointment, cancellationToken }),
      auditEventId: audit.id,
    };
  }

  /** RN-14: revalida o início com a duração atual do procedimento; devolve o fim. */
  private async offerableEnd(
    tx: Prisma.TransactionClient,
    professionalId: string,
    request: Request,
    now: Date,
  ): Promise<Date> {
    const procedure = request.serviceId
      ? await this.procedures.findOne(professionalId, request.serviceId, tx)
      : null;
    if (request.serviceId && !procedure?.active) {
      throw new DomainError('PROCEDURE_INACTIVE');
    }
    const durationMinutes = resolveDurationMinutes(procedure);
    const { startAt } = request;
    const endAt = addMinutes(startAt, durationMinutes);

    const date = localDateOf(startAt);
    // Ano fora do calendário suportado: indisponível como qualquer outro (RN-19).
    if (!isValidLocalDate(date)) throw new DomainError('SLOT_UNAVAILABLE');
    // Em sequência: a transação usa uma conexão só.
    const weeklyHours = await this.schedule.findWorkingHours(
      professionalId,
      tx,
    );
    const blocks = await this.schedule.findBlocksIntersecting(
      professionalId,
      startAt,
      endAt,
      tx,
    );
    const occupied = await this.appointments.findOccupyingIn(
      tx,
      professionalId,
      startAt,
      endAt,
    );
    const overrides = await this.overrides.findInRange(
      professionalId,
      date,
      date,
      tx,
    );
    const offerable = isOfferableStart(
      {
        fromDate: date,
        toDate: date,
        weeklyHours,
        blocks: blocks.map((b) => ({ start: b.startAt, end: b.endAt })),
        occupied: occupied.map((a) => ({ start: a.startAt, end: a.endAt })),
        holidays: holidaysForDates([date]),
        holidayOverrides: new Set(overrides.map((o) => o.date)),
        durationMinutes,
        now,
        timeZone: CLINIC_TIME_ZONE,
      },
      startAt,
    );
    if (!offerable) throw new DomainError('SLOT_UNAVAILABLE');
    return endAt;
  }

  /**
   * Mesma chave: mesmo conteúdo devolve o existente, diferente é IDEMPOTENCY_KEY_REUSED.
   * A duração não entra: o pedido público não a envia, e o procedimento pode ter mudado.
   */
  private async replay(
    db: Db,
    professionalId: string,
    request: Request,
  ): Promise<Booked | null> {
    const found = await this.appointments.findByIdempotencyKey(
      db,
      professionalId,
      request.idempotencyKey,
    );
    if (!found) return null;
    const { cancellationToken } = found;
    // `source`: uma rota anônima nunca devolve o que a dentista marcou.
    const same =
      found.source === 'PUBLIC' &&
      found.startAt.getTime() === request.startAt.getTime() &&
      found.serviceId === request.serviceId &&
      found.patientPhone === request.phone &&
      found.contactName === request.name &&
      found.contactEmail === request.email &&
      found.notes === request.notes;
    if (!same || cancellationToken === null) {
      throw new DomainError('IDEMPOTENCY_KEY_REUSED');
    }
    return {
      response: toResponse({ ...found, cancellationToken }),
      auditEventId: null,
    };
  }

  private async emitRequested(
    appointmentId: string,
    auditEventId: string,
    now: Date,
  ): Promise<void> {
    const payload: AppointmentRequested = {
      appointmentId,
      auditEventId,
      occurredAt: now.toISOString(),
      actor: 'PATIENT',
    };
    try {
      await this.events.emitAsync(AppointmentEvents.Requested, payload);
    } catch (err) {
      // O pedido já foi gravado: falha de listener não vira erro para o paciente.
      this.logger.error({
        event: 'appointment.requested.listener_failed',
        appointmentId,
        // Só o nome: a message de um listener pode conter dado pessoal.
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
