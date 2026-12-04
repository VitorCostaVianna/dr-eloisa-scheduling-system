import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import {
  type AffectedAppointmentDto,
  BLOCKS_LIST_MAX_DAYS,
  type BlockPreviewResponse,
  type ConfirmBlockRequest,
  type CreateBlockRequest,
  MAX_BLOCK_AFFECTED,
  type WorkingHoursDto,
} from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { assertLocalRange } from '../../common/validation/assert-local-range';
import { lockSchedule } from '../../common/prisma/advisory-lock';
import {
  addLocalDays,
  instantAt,
  isValidLocalDate,
  startOfLocalDay,
  type LocalDate,
} from '../../common/time/clinic-time';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentEvents,
  type AppointmentCancelled,
} from '../contracts/appointment-events';
import { affectedByBlock, validateKeepIds } from '../domain/block-impact';
import {
  AppointmentRepository,
  type BlockCandidateRecord,
} from '../infra/appointment.repository';
import { BlockRecord, ScheduleRepository } from '../infra/schedule.repository';

@Injectable()
export class ScheduleConfigService {
  private readonly logger = new Logger(ScheduleConfigService.name);

  constructor(
    private readonly schedule: ScheduleRepository,
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRepository,
    private readonly events: EventEmitter2,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** RN-43: afetados pelo bloqueio, sem escrita e sem lock. */
  async previewBlock(
    professionalId: string,
    req: CreateBlockRequest,
  ): Promise<BlockPreviewResponse> {
    const { startAt, endAt } = this.resolveRange(req);
    const affected = await this.affectedIn(
      this.prisma,
      professionalId,
      startAt,
      endAt,
      this.clock.now(),
    );
    this.assertNotTooMany(affected);
    return {
      startAt: startAt.toISOString(),
      endAt: endAt.toISOString(),
      affected: affected.map(toAffectedDto),
    };
  }

  /** Por dayOfWeek, startMinute. */
  listWorkingHours(professionalId: string): Promise<WorkingHoursDto[]> {
    return this.schedule.findWorkingHours(professionalId);
  }

  /** Bloqueios que intersectam [startOfLocalDay(from), startOfLocalDay(to+1)); máx. 366 dias. */
  listBlocks(
    professionalId: string,
    from: LocalDate,
    to: LocalDate,
  ): Promise<BlockRecord[]> {
    assertLocalRange(from, to, BLOCKS_LIST_MAX_DAYS);
    return this.schedule.findBlocksIntersecting(
      professionalId,
      startOfLocalDay(from),
      startOfLocalDay(addLocalDays(to, 1)),
    );
  }

  /**
   * RN-43, numa $transaction: lockSchedule → recalcula afetados → limite de 200
   * (BLOCK_TOO_MANY_AFFECTED) → valida keepIds
   * (INVALID_KEEP_IDS / BLOCK_AFFECTED_CHANGED) → insere o bloqueio → cancela os não
   * mantidos. Eventos só depois do commit. Intervalo invertido → VALIDATION_FAILED.
   */
  async createBlock(
    professionalId: string,
    req: ConfirmBlockRequest,
  ): Promise<BlockRecord> {
    const { startAt, endAt } = this.resolveRange(req);
    const reason = req.reason?.trim() ? req.reason.trim() : null;
    const now = this.clock.now();
    const out = await this.prisma.$transaction(
      async (tx) => {
        await lockSchedule(tx, professionalId);
        const affected = await this.affectedIn(
          tx,
          professionalId,
          startAt,
          endAt,
          now,
        );
        // Antes da validação de lista desatualizada: com 201 afetados vale 422, não 409.
        this.assertNotTooMany(affected);
        const verdict = validateKeepIds(
          affected.map((a) => a.id),
          req.affectedIds ?? [],
          req.keepIds ?? [],
        );
        if (verdict === 'KEEP_NOT_SUBSET') {
          throw new DomainError('INVALID_KEEP_IDS');
        }
        if (verdict === 'STALE') this.throwChanged(affected);
        const block = await this.schedule.insertBlock(tx, professionalId, {
          startAt,
          endAt,
          reason,
        });
        const keep = new Set(req.keepIds ?? []);
        const cancelled: AppointmentCancelled[] = [];
        for (const a of affected.filter((c) => !keep.has(c.id))) {
          const result = await this.appointments.transition(tx, {
            professionalId,
            id: a.id,
            from: ['PENDING', 'CONFIRMED'],
            startAt: { gt: now },
            intersects: { start: startAt, end: endAt },
            data: {
              status: 'CANCELLED',
              cancelledBy: 'DENTIST',
              cancelReason: 'BLOCK',
              cancelledAt: now,
              closedAt: now,
            },
            event: {
              type: 'CANCELLED',
              actor: 'DENTIST',
              toStatus: 'CANCELLED',
            },
          });
          if (!result.ok) {
            // Cancelado em paralelo (o cancelamento não pega o lock da agenda): rollback total.
            // O rollback desfaz os cancelamentos já feitos nesta tx: eles voltam à lista.
            const done = new Set(cancelled.map((c) => c.appointmentId));
            const fresh = await this.affectedIn(
              tx,
              professionalId,
              startAt,
              endAt,
              now,
            );
            const restored = affected.filter((c) => done.has(c.id));
            this.throwChanged(
              [...fresh, ...restored].sort(
                (x, y) => x.startAt.getTime() - y.startAt.getTime(),
              ),
            );
          }
          cancelled.push({
            appointmentId: a.id,
            auditEventId: result.auditEventId,
            occurredAt: now.toISOString(),
            actor: 'DENTIST',
            reason: 'BLOCK',
            previousStatus:
              result.fromStatus === 'PENDING' ? 'PENDING' : 'CONFIRMED',
            notifyPatient: a.contactEmail !== null,
          });
        }
        return { block, cancelled };
      },
      { timeout: 10_000, maxWait: 10_000 },
    );
    // Só depois do commit.
    for (const payload of out.cancelled) {
      try {
        await this.events.emitAsync(AppointmentEvents.Cancelled, payload);
      } catch (err) {
        // O bloqueio já foi gravado: falha de listener não o desfaz.
        this.logger.error({
          event: 'appointment.cancelled.listener_failed',
          appointmentId: payload.appointmentId,
          error: err instanceof Error ? err.name : 'unknown',
        });
      }
    }
    return out.block;
  }

  /** Inexistente → NOT_FOUND; log sem o motivo. */
  async deleteBlock(professionalId: string, id: string): Promise<void> {
    const count = await this.schedule.deleteBlock(professionalId, id);
    if (count === 0) throw new DomainError('NOT_FOUND');
    this.logger.log({ event: 'block.deleted', blockId: id });
  }

  private async affectedIn(
    db: Prisma.TransactionClient | PrismaService,
    professionalId: string,
    startAt: Date,
    endAt: Date,
    now: Date,
  ): Promise<BlockCandidateRecord[]> {
    const candidates = await this.appointments.findBlockCandidates(
      db,
      professionalId,
      startAt,
      endAt,
    );
    const ids = affectedByBlock(
      { start: startAt, end: endAt },
      candidates.map((c) => ({
        id: c.id,
        status: c.status,
        start: c.startAt,
        end: c.endAt,
        createdAt: c.createdAt,
      })),
      now,
    );
    const byId = new Map(candidates.map((c) => [c.id, c]));
    return ids.map((id) => byId.get(id)!);
  }

  private assertNotTooMany(affected: BlockCandidateRecord[]): void {
    if (affected.length > MAX_BLOCK_AFFECTED) {
      throw new DomainError('BLOCK_TOO_MANY_AFFECTED');
    }
  }

  private throwChanged(affected: BlockCandidateRecord[]): never {
    throw new DomainError('BLOCK_AFFECTED_CHANGED', {
      affected: affected.map(toAffectedDto),
    });
  }

  // Revalida a coerência que o DTO (campos opcionais por variante) não garante;
  // erro só com nomes de campo, nunca o conteúdo.
  private resolveRange(req: CreateBlockRequest): {
    startAt: Date;
    endAt: Date;
  } {
    if (req.kind === 'FULL_DAYS') {
      const { fromDate, toDate } = req;
      if (
        typeof fromDate !== 'string' ||
        typeof toDate !== 'string' ||
        !isValidLocalDate(fromDate) ||
        !isValidLocalDate(toDate) ||
        toDate < fromDate
      ) {
        throw new DomainError('VALIDATION_FAILED', {
          fields: ['fromDate', 'toDate'],
        });
      }
      return {
        startAt: instantAt(fromDate, 0),
        endAt: instantAt(addLocalDays(toDate, 1), 0),
      };
    }
    const start = new Date(req.startAt);
    const end = new Date(req.endAt);
    if (
      typeof req.startAt !== 'string' ||
      typeof req.endAt !== 'string' ||
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      end <= start
    ) {
      throw new DomainError('VALIDATION_FAILED', {
        fields: ['startAt', 'endAt'],
      });
    }
    return { startAt: start, endAt: end };
  }
}

function toAffectedDto(c: BlockCandidateRecord): AffectedAppointmentDto {
  return {
    id: c.id,
    startAt: c.startAt.toISOString(),
    endAt: c.endAt.toISOString(),
    patientName: c.contactName,
    procedureName: c.service?.name ?? null,
    status: c.status === 'PENDING' ? 'PENDING' : 'CONFIRMED',
    hasEmail: c.contactEmail !== null,
  };
}
