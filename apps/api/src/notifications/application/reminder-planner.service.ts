import { Inject, Injectable } from '@nestjs/common';
import {
  APPOINTMENT_READER,
  type AppointmentReader,
} from '../../scheduling/contracts/appointment-reader';
import { reminderDedupeKey } from '../domain/reminder-schedule';
import { NotificationRepository } from '../infra/notification.repository';
import { checkReminderDue } from './check-reminder-due';

// O lembrete mais adiantado sai às 07:00 da véspera de uma consulta das 11:59 (~29h).
const LOOKAHEAD_MS = 36 * 60 * 60_000;

@Injectable()
export class ReminderPlannerService {
  constructor(
    @Inject(APPOINTMENT_READER) private readonly reader: AppointmentReader,
    private readonly notifications: NotificationRepository,
  ) {}

  /**
   * Cria a `Notification` de cada lembrete devido em `now` (RN-62, RN-63). Baseado em
   * estado: depois de uma queda, pega tudo que venceu e ainda não começou.
   */
  async run(now: Date): Promise<{ planned: number }> {
    const upcoming = await this.reader.listConfirmedStartingBetween(
      now,
      new Date(now.getTime() + LOOKAHEAD_MS),
    );
    let planned = 0;
    for (const appointment of upcoming) {
      const dedupeKey = reminderDedupeKey(appointment.id, appointment.startAt);
      const exists = await this.notifications.existsByDedupeKey(dedupeKey);
      if (
        !(await checkReminderDue(this.notifications, appointment, now, exists))
      ) {
        continue;
      }
      // Conta o que foi criado de fato: outra instância pode ter chegado antes.
      planned += await this.notifications.createMany([
        {
          appointmentId: appointment.id,
          kind: 'reminder',
          dedupeKey,
          createdAt: now,
        },
      ]);
    }
    return { planned };
  }
}
