import { CLINIC_TIME_ZONE } from '../../common/time/clinic-time';
import type { AppointmentSnapshot } from '../../scheduling/contracts/appointment-reader';
import { isReminderDue, reminderDueAt } from '../domain/reminder-schedule';
import type { NotificationRepository } from '../infra/notification.repository';

/** RN-63 com o estado atual; usada ao planejar e de novo na hora de enviar. */
export async function checkReminderDue(
  notifications: NotificationRepository,
  appointment: AppointmentSnapshot,
  now: Date,
  reminderAlreadyPlanned: boolean,
): Promise<boolean> {
  const { id, status, contactEmail, startAt } = appointment;
  return isReminderDue(
    {
      status,
      contactEmail,
      startAt,
      now,
      reminderAlreadyPlanned,
      scheduleEmailAfterDue: await notifications.hasScheduleEmailSince(
        id,
        reminderDueAt(startAt, CLINIC_TIME_ZONE),
      ),
    },
    CLINIC_TIME_ZONE,
  );
}
