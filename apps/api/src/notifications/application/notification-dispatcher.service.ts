import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  APPOINTMENT_READER,
  type AppointmentReader,
  type AppointmentSnapshot,
} from '../../scheduling/contracts/appointment-reader';
import { isDentistKind } from '../domain/notification-kind';
import { reminderDedupeKey } from '../domain/reminder-schedule';
import { afterFailure } from '../domain/retry-policy';
import { renderEmail } from '../domain/templates/render-email';
import { EMAIL_CONFIG, type EmailConfig } from '../infra/email-config';
import {
  EMAIL_SENDER,
  EmailSendError,
  type EmailSender,
} from '../infra/email-sender';
import {
  NotificationRepository,
  type ClaimedNotification,
} from '../infra/notification.repository';
import { checkReminderDue } from './check-reminder-due';

export interface DispatchResult {
  sent: number;
  /** Tentativas que falharam nesta execução (com ou sem retentativa pela frente). */
  failed: number;
  /** Descartadas sem envio (`SKIPPED_STALE`). */
  skipped: number;
}

/** Só o nome do erro e o status do provedor: a mensagem pode trazer dado pessoal. */
function describeError(err: unknown): string {
  if (err instanceof EmailSendError) {
    return `${err.name}:${err.status ?? 'no_response'}`;
  }
  return err instanceof Error ? err.name : 'unknown';
}

@Injectable()
export class NotificationDispatcherService {
  private readonly logger = new Logger(NotificationDispatcherService.name);

  constructor(
    private readonly notifications: NotificationRepository,
    @Inject(APPOINTMENT_READER) private readonly reader: AppointmentReader,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
    @Inject(EMAIL_CONFIG) private readonly config: EmailConfig,
  ) {}

  /**
   * Reserva um lote vencido em `now` e envia (arquitetura §2.10). Entrega pelo menos uma
   * vez: queda entre o envio e o `SENT` reenvia depois da reserva, com a mesma chave de
   * idempotência.
   */
  async run(now: Date): Promise<DispatchResult> {
    const result: DispatchResult = { sent: 0, failed: 0, skipped: 0 };
    for (const row of await this.notifications.claimDue(now)) {
      let delivered: boolean;
      try {
        delivered = await this.deliver(row, now);
      } catch (err) {
        await this.recordFailure(row, describeError(err), now);
        result.failed += 1;
        continue;
      }
      if (delivered) {
        await this.notifications.markSent(row.id, now);
        result.sent += 1;
      } else {
        await this.notifications.markSkipped(row.id);
        result.skipped += 1;
      }
    }
    return result;
  }

  /** `false` = não há mais o que enviar. Destinatário e conteúdo são os de agora. */
  private async deliver(row: ClaimedNotification, now: Date): Promise<boolean> {
    const appointment =
      row.appointmentId && (await this.reader.getSnapshot(row.appointmentId));
    if (!appointment) return false;
    const to = isDentistKind(row.kind)
      ? this.config.dentistEmail
      : appointment.contactEmail;
    if (!to) return false;
    if (
      row.kind === 'reminder' &&
      !(await this.isCurrent(row, appointment, now))
    ) {
      return false;
    }

    const { webBaseUrl, clinic, replyTo } = this.config;
    const { cancellationToken } = appointment;
    const email = renderEmail(row.kind, {
      ...appointment,
      cancelUrl: cancellationToken
        ? `${webBaseUrl}/cancelar#${cancellationToken}`
        : null,
      panelUrl: `${webBaseUrl}/dashboard/pedidos/${appointment.id}`,
      clinic,
    });
    await this.sender.send({ ...email, to, replyTo, idempotencyKey: row.id });
    return true;
  }

  /** O lembrete ainda é do horário atual e continua devido (RN-63). */
  private async isCurrent(
    row: ClaimedNotification,
    appointment: AppointmentSnapshot,
    now: Date,
  ): Promise<boolean> {
    return (
      row.dedupeKey ===
        reminderDedupeKey(appointment.id, appointment.startAt) &&
      checkReminderDue(this.notifications, appointment, now, false)
    );
  }

  private async recordFailure(
    row: ClaimedNotification,
    error: string,
    now: Date,
  ): Promise<void> {
    const decision = afterFailure(row.attempts, now);
    if (decision.status === 'FAILED') {
      await this.notifications.markFailed(row.id, error);
    } else {
      await this.notifications.markRetry(row.id, decision.nextAttemptAt, error);
    }
    this.logger.warn({
      event: 'notification.send_failed',
      notificationId: row.id,
      kind: row.kind,
      attempts: row.attempts,
      status: decision.status,
      error,
    });
  }
}
