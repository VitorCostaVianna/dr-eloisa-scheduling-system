// RN-62, RN-63: momento do lembrete e se ele ainda deve sair.
import {
  addLocalDays,
  instantAt,
  localDateOf,
  localMinuteOf,
} from '../../common/time/clinic-time';

const SEND_MINUTE = 7 * 60;
// A partir do meio-dia a consulta é "à tarde" e o lembrete sai no próprio dia.
const AFTERNOON_MINUTE = 12 * 60;

export interface ReminderDueInput {
  status: string;
  contactEmail: string | null;
  startAt: Date;
  now: Date;
  reminderAlreadyPlanned: boolean;
  /** Existe e-mail com o horário (PENDING ou SENT) criado em >= dueAt. */
  scheduleEmailAfterDue: boolean;
}

export function reminderDueAt(startAt: Date, timeZone: string): Date {
  const day = localDateOf(startAt, timeZone);
  const morning = localMinuteOf(startAt, timeZone) < AFTERNOON_MINUTE;
  return instantAt(
    morning ? addLocalDays(day, -1) : day,
    SEND_MINUTE,
    timeZone,
  );
}

export function isReminderDue(
  input: ReminderDueInput,
  timeZone: string,
): boolean {
  return (
    input.status === 'CONFIRMED' &&
    !!input.contactEmail &&
    !input.reminderAlreadyPlanned &&
    !input.scheduleEmailAfterDue &&
    reminderDueAt(input.startAt, timeZone) <= input.now &&
    input.now < input.startAt
  );
}

/** Um lembrete por agendamento e horário: remarcar gera chave nova. */
export function reminderDedupeKey(
  appointmentId: string,
  startAt: Date,
): string {
  return `reminder:${appointmentId}:${startAt.toISOString()}`;
}
