import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { CLOCK, type Clock } from '../../common/time/clock';
import {
  APPOINTMENT_READER,
  type AppointmentReader,
} from '../../scheduling/contracts/appointment-reader';
import {
  AppointmentEvents,
  type AppointmentCancelled,
  type AppointmentConfirmed,
  type AppointmentContactUpdated,
  type AppointmentExpired,
  type AppointmentRejected,
  type AppointmentRequested,
  type AppointmentRescheduled,
} from '../../scheduling/contracts/appointment-events';
import { planNotifications, type PlanInput } from '../domain/notification-plan';
import { NotificationRepository } from '../infra/notification.repository';

// Com `promisify`, o `emitAsync` do caso de uso espera a gravação antes de responder.
const OPTIONS = { async: true, promisify: true };

/** Evento do agendamento → linhas na outbox. O envio é do despachante. */
@Injectable()
export class AppointmentEventsListener {
  private readonly logger = new Logger(AppointmentEventsListener.name);

  constructor(
    @Inject(APPOINTMENT_READER) private readonly reader: AppointmentReader,
    private readonly notifications: NotificationRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @OnEvent(AppointmentEvents.Requested, OPTIONS)
  onRequested(event: AppointmentRequested): Promise<void> {
    return this.enqueue(event, { event: 'requested' });
  }

  @OnEvent(AppointmentEvents.Confirmed, OPTIONS)
  onConfirmed(event: AppointmentConfirmed): Promise<void> {
    const { via, notifyPatient } = event;
    return this.enqueue(event, { event: 'confirmed', via, notifyPatient });
  }

  @OnEvent(AppointmentEvents.Rejected, OPTIONS)
  onRejected(event: AppointmentRejected): Promise<void> {
    return this.enqueue(event, { event: 'rejected' });
  }

  @OnEvent(AppointmentEvents.Cancelled, OPTIONS)
  onCancelled(event: AppointmentCancelled): Promise<void> {
    const { reason, notifyPatient } = event;
    return this.enqueue(event, { event: 'cancelled', reason, notifyPatient });
  }

  @OnEvent(AppointmentEvents.Expired, OPTIONS)
  onExpired(event: AppointmentExpired): Promise<void> {
    return this.enqueue(event, { event: 'expired' });
  }

  @OnEvent(AppointmentEvents.Rescheduled, OPTIONS)
  onRescheduled(event: AppointmentRescheduled): Promise<void> {
    const { notifyPatient } = event;
    return this.enqueue(event, { event: 'rescheduled', notifyPatient });
  }

  @OnEvent(AppointmentEvents.ContactUpdated, OPTIONS)
  onContactUpdated(event: AppointmentContactUpdated): Promise<void> {
    return this.enqueue(event, { event: 'contact_updated' });
  }

  /** Nunca rejeita: a transição já foi gravada e e-mail não vira erro HTTP (CA-4.12). */
  private async enqueue(
    { appointmentId, auditEventId }: AppointmentRequested,
    input: PlanInput,
  ): Promise<void> {
    try {
      const snapshot = await this.reader.getSnapshot(appointmentId);
      if (!snapshot) return;
      const kinds = planNotifications(input, !!snapshot.contactEmail);
      if (kinds.length === 0) return;
      const createdAt = this.clock.now();
      await this.notifications.createMany(
        kinds.map((kind) => ({
          appointmentId,
          kind,
          dedupeKey: `${kind}:${auditEventId}`,
          createdAt,
        })),
      );
    } catch (err) {
      // Só o nome do erro: a mensagem pode trazer dado pessoal.
      this.logger.error({
        event: 'notification.enqueue_failed',
        appointmentId,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
