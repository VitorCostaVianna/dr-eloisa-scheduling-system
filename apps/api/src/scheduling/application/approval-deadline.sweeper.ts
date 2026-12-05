import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentEvents,
  type AppointmentCancelled,
  type AppointmentExpired,
} from '../contracts/appointment-events';
import { pendingOutcome } from '../domain/appointment-rules';
import {
  AppointmentRepository,
  type PendingDeadlineRecord,
} from '../infra/appointment.repository';
import { ProfessionalContextService } from './professional-context.service';

const TX_OPTIONS = { timeout: 10_000, maxWait: 10_000 } as const;

export interface ApprovalSweepResult {
  cancelled: number;
  expired: number;
  failed: number;
}

type Outcome = 'APPROVAL_TIMEOUT' | 'EXPIRED';

/** T6 e T8 (RN-23 a RN-25). */
@Injectable()
export class ApprovalDeadlineSweeper {
  private readonly logger = new Logger(ApprovalDeadlineSweeper.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly context: ProfessionalContextService,
    private readonly appointments: AppointmentRepository,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * PENDING com startAt <= now + 24h; pendingOutcome decide T6 ou T8. Uma transação por
   * linha, evento depois do commit; a falha de uma linha conta em `failed` e não impede as
   * demais.
   */
  async run(now: Date): Promise<ApprovalSweepResult> {
    const professionalId = await this.context.forPublic();
    const due = await this.appointments.findDueForApprovalDeadline(
      this.prisma,
      professionalId,
      now,
    );
    const result: ApprovalSweepResult = { cancelled: 0, expired: 0, failed: 0 };
    for (const a of due) {
      const outcome = pendingOutcome(a, now);
      if (outcome === 'OPEN') continue;
      let applied: { auditEventId: string } | null;
      try {
        applied = await this.apply(a, outcome, now);
      } catch (err) {
        result.failed++;
        // Só o nome do erro: a mensagem pode trazer dado pessoal.
        this.logger.error({
          event: 'job.row_failed',
          job: 'approval-deadline',
          appointmentId: a.id,
          error: err instanceof Error ? err.name : 'unknown',
        });
        continue;
      }
      // Outra transação chegou antes (outra execução, o link do paciente): o evento é dela.
      if (!applied) continue;
      if (outcome === 'EXPIRED') result.expired++;
      else result.cancelled++;
      // Só depois do commit.
      await this.emit(a.id, applied.auditEventId, outcome, now);
    }
    return result;
  }

  /**
   * Sem lockSchedule: encerrar não aumenta a ocupação, e a transação trava uma linha só,
   * então não fecha ciclo com ninguém. O UPDATE condicional decide as corridas.
   */
  private apply(
    a: PendingDeadlineRecord,
    outcome: Outcome,
    now: Date,
  ): Promise<{ auditEventId: string } | null> {
    return this.prisma.$transaction(
      (tx) =>
        outcome === 'EXPIRED'
          ? this.appointments.expireLastMinuteRequest(tx, a.id, now)
          : this.appointments.cancelForApprovalTimeout(tx, a.id, now),
      TX_OPTIONS,
    );
  }

  private async emit(
    appointmentId: string,
    auditEventId: string,
    outcome: Outcome,
    now: Date,
  ): Promise<void> {
    const base = {
      appointmentId,
      auditEventId,
      occurredAt: now.toISOString(),
      actor: 'SYSTEM' as const,
    };
    const name =
      outcome === 'EXPIRED'
        ? AppointmentEvents.Expired
        : AppointmentEvents.Cancelled;
    const payload: AppointmentExpired | AppointmentCancelled =
      outcome === 'EXPIRED'
        ? base
        : {
            ...base,
            reason: 'APPROVAL_TIMEOUT',
            previousStatus: 'PENDING',
            notifyPatient: true,
          };
    try {
      await this.events.emitAsync(name, payload);
    } catch (err) {
      // A transição já foi gravada: falha de listener não a desfaz.
      this.logger.error({
        event: `${name}.listener_failed`,
        appointmentId,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
