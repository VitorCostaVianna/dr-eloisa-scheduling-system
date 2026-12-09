import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { NotificationKind } from '../domain/notification-kind';

export interface NewNotification {
  appointmentId: string;
  kind: NotificationKind;
  dedupeKey: string;
  /** Do `Clock` (RN-63); vale também como primeiro `nextAttemptAt`. */
  createdAt: Date;
}

export interface ClaimedNotification {
  id: string;
  appointmentId: string | null;
  kind: NotificationKind;
  dedupeKey: string;
  /** Já contando a tentativa desta reserva. */
  attempts: number;
}

const BATCH_SIZE = 20;
// Maior que o lote inteiro estourando o prazo de envio (20 × 10 s).
const LEASE_MS = 5 * 60_000;
// Linha encerrada sem envio: não há retentativa e o paciente não recebeu nada.
const SKIPPED = 'SKIPPED_STALE';
/** E-mails que informam o horário ao paciente (RN-63, item 3). */
const SCHEDULE_KINDS: NotificationKind[] = [
  'confirmed',
  'direct_booking',
  'rescheduled',
];

/**
 * Única porta para a tabela `Notification`. Os desfechos usam `updateMany`: o expurgo
 * pode apagar a linha (cascade) entre a reserva e a gravação.
 */
@Injectable()
export class NotificationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Cria como `PENDING`, ignorando `dedupeKey` repetida. Devolve quantas criou. */
  async createMany(rows: NewNotification[]): Promise<number> {
    const { count } = await this.prisma.notification.createMany({
      data: rows.map((row) => ({
        ...row,
        status: 'PENDING',
        nextAttemptAt: row.createdAt,
      })),
      skipDuplicates: true,
    });
    return count;
  }

  /**
   * Reserva até 20 `PENDING` vencidas (`nextAttemptAt <= now`): empurra `nextAttemptAt` em
   * 5 min e incrementa `attempts` (arquitetura §2.10). `SKIP LOCKED` faz duas instâncias
   * pegarem lotes diferentes; a CTE garante que o `LIMIT` seja avaliado uma vez só.
   */
  claimDue(now: Date): Promise<ClaimedNotification[]> {
    const leaseUntil = new Date(now.getTime() + LEASE_MS);
    return this.prisma.$queryRaw<ClaimedNotification[]>`
      WITH due AS (
        SELECT id FROM "Notification"
        WHERE status = 'PENDING' AND "nextAttemptAt" <= ${now}
        ORDER BY "nextAttemptAt"
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "Notification" AS n
      SET "nextAttemptAt" = ${leaseUntil}, attempts = n.attempts + 1
      FROM due
      WHERE n.id = due.id
      RETURNING n.id, n."appointmentId", n.kind, n."dedupeKey", n.attempts`;
  }

  async markSent(id: string, sentAt: Date): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { id },
      data: { status: 'SENT', sentAt, lastError: null },
    });
  }

  /** `SENT` com `lastError = 'SKIPPED_STALE'`: nada foi enviado. */
  async markSkipped(id: string): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { id },
      data: { status: 'SENT', lastError: SKIPPED },
    });
  }

  /** Continua `PENDING`. `lastError` sem dado pessoal. */
  async markRetry(
    id: string,
    nextAttemptAt: Date,
    lastError: string,
  ): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { id },
      data: { nextAttemptAt, lastError },
    });
  }

  async markFailed(id: string, lastError: string): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { id },
      data: { status: 'FAILED', lastError },
    });
  }

  countFailed(): Promise<number> {
    return this.prisma.notification.count({ where: { status: 'FAILED' } });
  }

  async oldestPendingCreatedAt(): Promise<Date | null> {
    const oldest = await this.prisma.notification.findFirst({
      where: { status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    return oldest?.createdAt ?? null;
  }

  async existsByDedupeKey(dedupeKey: string): Promise<boolean> {
    return (await this.prisma.notification.count({ where: { dedupeKey } })) > 0;
  }

  /**
   * RN-63, item 3: há e-mail com o horário, enviado ou por enviar, com
   * `createdAt >= since`? Linha descartada sem envio não conta.
   */
  async hasScheduleEmailSince(
    appointmentId: string,
    since: Date,
  ): Promise<boolean> {
    const count = await this.prisma.notification.count({
      where: {
        appointmentId,
        kind: { in: SCHEDULE_KINDS },
        createdAt: { gte: since },
        status: { in: ['PENDING', 'SENT'] },
        // `not` sozinho excluiria também os nulos.
        OR: [{ lastError: null }, { lastError: { not: SKIPPED } }],
      },
    });
    return count > 0;
  }
}
