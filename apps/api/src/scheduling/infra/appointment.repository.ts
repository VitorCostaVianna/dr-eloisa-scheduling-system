import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type AppointmentEventType,
  type AppointmentSource,
  type AppointmentStatus,
  type CancelReason,
  type CancelledBy,
} from '@prisma/client';
import { isStorableText } from '../../common/validation/storable-text';
import type { PrismaService } from '../../prisma/prisma.service';
import {
  pendingOutcome,
  timedOutStartBound,
} from '../domain/appointment-rules';
import { PURGEABLE_STATUSES } from '../domain/purge-policy';
import { NON_OCCUPYING_STATUSES } from '../domain/statuses';

/** Leitura fora ou dentro da transação. */
export type Db = Prisma.TransactionClient | PrismaService;

export interface AppointmentRecord {
  id: string;
  professionalId: string;
  patientId: string;
  serviceId: string | null;
  status: AppointmentStatus;
  source: AppointmentSource;
  startAt: Date;
  endAt: Date;
  contactName: string;
  contactEmail: string | null;
  notes: string | null;
  cancellationToken: string | null;
  confirmedAt: Date | null;
  cancelledBy: CancelledBy | null;
  cancelReason: CancelReason | null;
  closedAt: Date | null;
  idempotencyKey: string | null;
  createdAt: Date;
}

/** Item da lista de pedidos (CA-3.22), com o cadastro para o sinal de divergência (RN-15). */
export type PendingRecord = AppointmentRecord & {
  procedureName: string | null;
  patient: { name: string; email: string | null };
};

/** O que o job de prazo precisa para decidir o desfecho (pendingOutcome). */
export interface PendingDeadlineRecord {
  id: string;
  createdAt: Date;
  startAt: Date;
}

/** Para o 409 APPOINTMENT_OVERLAP e a prévia de bloqueio. */
export interface ConflictRecord {
  id: string;
  startAt: Date;
  endAt: Date;
  contactName: string;
  status: AppointmentStatus;
}

/** Candidato a afetado por um bloqueio (RN-43): só o que o painel mostra. */
export interface BlockCandidateRecord {
  id: string;
  startAt: Date;
  endAt: Date;
  contactName: string;
  contactEmail: string | null;
  status: AppointmentStatus;
  service: { name: string } | null;
  createdAt: Date;
}

/** Sem nome, telefone, e-mail, observação nem token (spec 6.7). */
export interface NewAppointmentEvent {
  appointmentId: string;
  type: AppointmentEventType;
  actor: CancelledBy;
  fromStatus?: AppointmentStatus | null;
  toStatus: AppointmentStatus;
  fromStartAt?: Date | null;
  fromEndAt?: Date | null;
  toStartAt?: Date | null;
  toEndAt?: Date | null;
}

export interface TransitionInput {
  professionalId: string;
  id: string;
  /**
   * Status de origem aceitos. A ORDEM importa: informe na ordem do ciclo de vida
   * (anterior primeiro, ex.: [PENDING, CONFIRMED]). O laço tenta um updateMany por
   * status; na ordem inversa, uma transição concorrente PENDING→CONFIRMED pode fazer
   * as duas tentativas falharem e devolver ok:false com current.status dentro de `from`.
   */
  from: AppointmentStatus[];
  /** Guarda de tempo com o `now` da aplicação. */
  startAt?: { gt: Date } | { lte: Date };
  /**
   * Só casa se o agendamento intersecta [start, end) (startAt < end e endAt > start). Usado
   * pelo bloqueio (RN-43) para não cancelar quem foi remarcado para fora do período.
   */
  intersects?: { start: Date; end: Date };
  /** Só casa se o link ainda é este: usado pelo paciente, cujo acesso pode ser rotacionado. */
  cancellationToken?: string;
  /** Nunca muda identidade, dono, origem nem chave de idempotência. */
  data: Omit<
    Prisma.AppointmentUncheckedUpdateManyInput,
    'id' | 'professionalId' | 'patientId' | 'source' | 'idempotencyKey'
  >;
  /** `fromStatus` é o status de `from` que casou no updateMany, não informado. */
  event: {
    type: AppointmentEventType;
    actor: CancelledBy;
    toStatus: AppointmentStatus;
    fromStartAt?: Date | null;
    fromEndAt?: Date | null;
    toStartAt?: Date | null;
    toEndAt?: Date | null;
  };
}

export type TransitionResult =
  | { ok: true; auditEventId: string; fromStatus: AppointmentStatus }
  | { ok: false; current: AppointmentRecord | null };

/** Ocupantes (não cancelados/rejeitados/expirados) em [from, to): fim == início não ocupa. */
function occupyingIn(
  professionalId: string,
  from: Date,
  to: Date,
): Prisma.AppointmentWhereInput {
  return {
    professionalId,
    status: { notIn: [...NON_OCCUPYING_STATUSES] },
    startAt: { lt: to },
    endAt: { gt: from },
  };
}

/**
 * Pré-filtro dos pedidos abertos. O prazo compara createdAt com startAt, o que o WHERE do
 * Prisma não expressa: o resto fica com pendingOutcome, a regra única.
 */
function pendingNotStarted(
  professionalId: string,
  now: Date,
): Prisma.AppointmentWhereInput {
  return { professionalId, status: 'PENDING', startAt: { gt: now } };
}

const APPOINTMENT_SELECT = {
  id: true,
  professionalId: true,
  patientId: true,
  serviceId: true,
  status: true,
  source: true,
  startAt: true,
  endAt: true,
  contactName: true,
  contactEmail: true,
  notes: true,
  cancellationToken: true,
  confirmedAt: true,
  cancelledBy: true,
  cancelReason: true,
  closedAt: true,
  idempotencyKey: true,
  createdAt: true,
} satisfies Prisma.AppointmentSelect;

@Injectable()
export class AppointmentRepository {
  /**
   * CONFIRMED, source DENTIST, confirmedAt = now. Não captura erro: o caso de uso trata
   * isOverlapViolation / isUniqueViolation(err, 'idempotencyKey') fora da tx.
   */
  insertConfirmedDirect(
    tx: Prisma.TransactionClient,
    a: {
      professionalId: string;
      patientId: string;
      serviceId: string | null;
      startAt: Date;
      endAt: Date;
      contactName: string;
      contactEmail: string | null;
      notes: string | null;
      cancellationToken: string | null;
      idempotencyKey: string;
      now: Date;
    },
  ): Promise<AppointmentRecord> {
    const { now, ...fields } = a;
    return tx.appointment.create({
      data: {
        ...fields,
        status: 'CONFIRMED',
        source: 'DENTIST',
        confirmedAt: now,
      },
      select: APPOINTMENT_SELECT,
    });
  }

  /** T1: PENDING, source PUBLIC. Como insertConfirmedDirect, não captura erro. */
  insertPendingPublic(
    tx: Prisma.TransactionClient,
    a: {
      professionalId: string;
      patientId: string;
      serviceId: string | null;
      startAt: Date;
      endAt: Date;
      contactName: string;
      contactEmail: string;
      notes: string | null;
      cancellationToken: string;
      idempotencyKey: string;
      now: Date;
    },
  ): Promise<AppointmentRecord> {
    const { now, ...fields } = a;
    return tx.appointment.create({
      data: { ...fields, status: 'PENDING', source: 'PUBLIC', createdAt: now },
      select: APPOINTMENT_SELECT,
    });
  }

  /** RN-18: pedidos PENDING do telefone que ainda não começaram. */
  countFuturePending(
    tx: Prisma.TransactionClient,
    professionalId: string,
    patientPhone: string,
    now: Date,
  ): Promise<number> {
    return tx.appointment.count({
      where: {
        professionalId,
        status: 'PENDING',
        startAt: { gt: now },
        patient: { phone: patientPhone },
      },
    });
  }

  /** PENDING com prazo aberto em `now` (RN-23 a RN-26), ordenados por startAt. */
  async findOpenPending(
    db: Db,
    professionalId: string,
    now: Date,
  ): Promise<PendingRecord[]> {
    const rows = await db.appointment.findMany({
      where: pendingNotStarted(professionalId, now),
      select: {
        ...APPOINTMENT_SELECT,
        service: { select: { name: true } },
        patient: { select: { name: true, email: true } },
      },
      orderBy: { startAt: 'asc' },
    });
    return rows
      .filter((r) => pendingOutcome(r, now) === 'OPEN')
      .map(({ service, ...r }) => ({
        ...r,
        procedureName: service?.name ?? null,
      }));
  }

  /** Mesmo critério de findOpenPending. */
  async countOpenPending(
    db: Db,
    professionalId: string,
    now: Date,
  ): Promise<number> {
    const rows = await db.appointment.findMany({
      where: pendingNotStarted(professionalId, now),
      select: { createdAt: true, startAt: true },
    });
    return rows.filter((r) => pendingOutcome(r, now) === 'OPEN').length;
  }

  /** Busca por igualdade no índice único (spec 10.4). */
  findByCancellationToken(
    db: Db,
    professionalId: string,
    token: string,
  ): Promise<AppointmentRecord | null> {
    // Texto que o banco recusa (seria 500): nenhum token gravado o contém.
    if (!isStorableText(token)) return Promise.resolve(null);
    return db.appointment.findFirst({
      where: { cancellationToken: token, professionalId },
      select: APPOINTMENT_SELECT,
    });
  }

  /**
   * T5/T10: CANCELLED por PATIENT + AppointmentEvent na mesma tx. `startAt` é a guarda de
   * tempo (T5: openRequestStartBound; T10: > now); `token`, a de acesso (spec 10.4).
   * O cancellationToken fica gravado: o link passa a mostrar "cancelado".
   */
  cancelByPatient(
    tx: Prisma.TransactionClient,
    c: {
      professionalId: string;
      id: string;
      from: 'PENDING' | 'CONFIRMED';
      startAt: { gt: Date };
      token: string;
    },
    now: Date,
  ): Promise<TransitionResult> {
    return this.transition(tx, {
      professionalId: c.professionalId,
      id: c.id,
      from: [c.from],
      startAt: c.startAt,
      cancellationToken: c.token,
      data: {
        status: 'CANCELLED',
        cancelledBy: 'PATIENT',
        cancelReason: 'PATIENT',
        cancelledAt: now,
        closedAt: now,
      },
      event: { type: 'CANCELLED', actor: 'PATIENT', toStatus: 'CANCELLED' },
    });
  }

  /**
   * T5b e T6 (RN-54): a única função do cancelamento por prazo vencido. CANCELLED por
   * SYSTEM + APPROVAL_TIMEOUT e AppointmentEvent na mesma tx, mesmo depois do início
   * (RN-25). null: não é (mais) um PENDING com esse prazo vencido, e nada foi gravado.
   * Não emite evento: quem chama emite depois do commit.
   */
  async cancelForApprovalTimeout(
    tx: Prisma.TransactionClient,
    id: string,
    now: Date,
  ): Promise<{ auditEventId: string } | null> {
    // Sem lock: createdAt e startAt de um PENDING não mudam (RN-22) e o status é
    // reconferido pelo UPDATE condicional.
    const a = await this.findDeadlineState(tx, id);
    if (a?.status !== 'PENDING') return null;
    if (pendingOutcome(a, now) !== 'APPROVAL_TIMEOUT') return null;
    const result = await this.transition(tx, {
      professionalId: a.professionalId,
      id,
      from: ['PENDING'],
      startAt: timedOutStartBound(now),
      data: {
        status: 'CANCELLED',
        cancelledBy: 'SYSTEM',
        cancelReason: 'APPROVAL_TIMEOUT',
        cancelledAt: now,
        closedAt: now,
      },
      event: { type: 'CANCELLED', actor: 'SYSTEM', toStatus: 'CANCELLED' },
    });
    return result.ok ? { auditEventId: result.auditEventId } : null;
  }

  /** O que decide o desfecho de um pedido por prazo (T5b, T6, T8). */
  private findDeadlineState(tx: Prisma.TransactionClient, id: string) {
    return tx.appointment.findUnique({
      where: { id },
      select: {
        professionalId: true,
        status: true,
        createdAt: true,
        startAt: true,
      },
    });
  }

  /** Candidatos do job de prazo: PENDING com startAt <= now + 24h (timedOutStartBound). */
  findDueForApprovalDeadline(
    db: Db,
    professionalId: string,
    now: Date,
  ): Promise<PendingDeadlineRecord[]> {
    return db.appointment.findMany({
      where: {
        professionalId,
        status: 'PENDING',
        startAt: timedOutStartBound(now),
      },
      select: { id: true, createdAt: true, startAt: true },
      orderBy: { startAt: 'asc' },
    });
  }

  /**
   * T8 (RN-25): EXPIRED por SYSTEM e AppointmentEvent na mesma tx. Mesmo contrato de
   * cancelForApprovalTimeout: null se não é (mais) um PENDING em cima da hora já iniciado;
   * não emite evento.
   */
  async expireLastMinuteRequest(
    tx: Prisma.TransactionClient,
    id: string,
    now: Date,
  ): Promise<{ auditEventId: string } | null> {
    // Sem lock, como em cancelForApprovalTimeout.
    const a = await this.findDeadlineState(tx, id);
    if (a?.status !== 'PENDING') return null;
    if (pendingOutcome(a, now) !== 'EXPIRED') return null;
    const result = await this.transition(tx, {
      professionalId: a.professionalId,
      id,
      from: ['PENDING'],
      startAt: { lte: now },
      data: { status: 'EXPIRED', closedAt: now },
      event: { type: 'EXPIRED', actor: 'SYSTEM', toStatus: 'EXPIRED' },
    });
    return result.ok ? { auditEventId: result.auditEventId } : null;
  }

  /**
   * T14: apaga os PURGEABLE_STATUSES com closedAt <= cutoff (eventos e notificações caem
   * por cascade). Uma entrada por agendamento apagado.
   */
  deleteClosedUpTo(
    tx: Prisma.TransactionClient,
    professionalId: string,
    cutoff: Date,
  ): Promise<{ patientId: string }[]> {
    // SQL porque o deleteMany do Prisma não devolve as linhas. A data vai como texto ISO
    // convertido no banco: sem depender do fuso da sessão.
    return tx.$queryRaw<{ patientId: string }[]>`
      DELETE FROM "Appointment"
      WHERE "professionalId" = ${professionalId}
        AND "status" = ANY(${[...PURGEABLE_STATUSES]}::text[]::"AppointmentStatus"[])
        AND "closedAt" <= ${cutoff.toISOString()}::text::timestamptz
      RETURNING "patientId"`;
  }

  findById(
    db: Db,
    professionalId: string,
    id: string,
  ): Promise<AppointmentRecord | null> {
    return db.appointment.findFirst({
      where: { id, professionalId },
      select: APPOINTMENT_SELECT,
    });
  }

  /**
   * Lock de linha (`FOR UPDATE`) para serializar mudanças do mesmo agendamento (arquitetura
   * §2.8), inclusive com ações que não pegam o lockSchedule. Deve vir antes da leitura que
   * fornece o "antes" da guarda e do evento; quem também usa lockSchedule o toma antes deste.
   */
  async lockById(
    tx: Prisma.TransactionClient,
    professionalId: string,
    id: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "Appointment" WHERE "id" = ${id} AND "professionalId" = ${professionalId} FOR UPDATE`;
  }

  async findByIdempotencyKey(
    db: Db,
    professionalId: string,
    key: string,
  ): Promise<(AppointmentRecord & { patientPhone: string }) | null> {
    const row = await db.appointment.findFirst({
      where: { professionalId, idempotencyKey: key },
      select: { ...APPOINTMENT_SELECT, patient: { select: { phone: true } } },
    });
    if (!row) return null;
    const { patient, ...record } = row;
    return { ...record, patientPhone: patient.phone };
  }

  /** Semiaberto [from, to): quem termina em `from` ou começa em `to` não ocupa a janela. */
  findOccupyingIn(
    db: Db,
    professionalId: string,
    from: Date,
    to: Date,
    excludeId?: string,
  ): Promise<ConflictRecord[]> {
    return db.appointment.findMany({
      where: {
        ...occupyingIn(professionalId, from, to),
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: {
        id: true,
        startAt: true,
        endAt: true,
        contactName: true,
        status: true,
      },
      orderBy: { startAt: 'asc' },
    });
  }

  /** Como findOccupyingIn, com e-mail e nome do serviço para a prévia de bloqueio (RN-43). */
  findBlockCandidates(
    db: Db,
    professionalId: string,
    from: Date,
    to: Date,
  ): Promise<BlockCandidateRecord[]> {
    return db.appointment.findMany({
      where: {
        ...occupyingIn(professionalId, from, to),
      },
      select: {
        id: true,
        startAt: true,
        endAt: true,
        contactName: true,
        contactEmail: true,
        status: true,
        service: { select: { name: true } },
        createdAt: true,
      },
      orderBy: { startAt: 'asc' },
    });
  }

  /** updateMany condicional + AppointmentEvent na mesma tx; count 0 → relê o estado atual. */
  async transition(
    tx: Prisma.TransactionClient,
    t: TransitionInput,
  ): Promise<TransitionResult> {
    // Um status por vez, na ordem de `from`: o que casou é o fromStatus do evento, sem
    // leitura prévia que pudesse ficar velha numa corrida.
    for (const fromStatus of t.from) {
      const { count } = await tx.appointment.updateMany({
        where: {
          id: t.id,
          professionalId: t.professionalId,
          status: fromStatus,
          ...(t.cancellationToken
            ? { cancellationToken: t.cancellationToken }
            : {}),
          ...(t.startAt ? { startAt: t.startAt } : {}),
          ...(t.intersects
            ? {
                AND: [
                  { startAt: { lt: t.intersects.end } },
                  { endAt: { gt: t.intersects.start } },
                ],
              }
            : {}),
        },
        data: t.data,
      });
      if (count === 1) {
        const { id } = await this.recordEvent(tx, {
          appointmentId: t.id,
          ...t.event,
          fromStatus,
        });
        return { ok: true, auditEventId: id, fromStatus };
      }
    }
    const current = await this.findById(tx, t.professionalId, t.id);
    return { ok: false, current };
  }

  /**
   * Usado por T2 (sem updateMany). Não confere se appointmentId pertence ao
   * professionalId: isso é garantia de quem chama (só recebe id recém-criado ou
   * transicionado na mesma tx).
   */
  async recordEvent(
    tx: Prisma.TransactionClient,
    e: NewAppointmentEvent,
  ): Promise<{ id: string }> {
    return tx.appointmentEvent.create({
      data: {
        appointmentId: e.appointmentId,
        type: e.type,
        actor: e.actor,
        fromStatus: e.fromStatus ?? null,
        toStatus: e.toStatus,
        fromStartAt: e.fromStartAt ?? null,
        fromEndAt: e.fromEndAt ?? null,
        toStartAt: e.toStartAt ?? null,
        toEndAt: e.toEndAt ?? null,
      },
      select: { id: true },
    });
  }
}
