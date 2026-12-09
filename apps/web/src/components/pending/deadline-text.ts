import type { PendingAppointmentDto } from '@sistema-agendamento/shared-types';
import { formatClinicTime } from '@/lib/clinic-time';
import { PENDING_TEXTS } from './pending-texts';

const HOUR_MS = 3_600_000;

/** CA-3.22: texto do prazo de um pedido em `now` (instante ISO). */
export function deadlineText(deadline: PendingAppointmentDto['deadline'], now: string): string {
  // Em cima da hora (RN-24) o prazo é o próprio início, a menos de 24h: a hora basta.
  if (deadline.kind === 'EXPIRES') return PENDING_TEXTS.expires(formatClinicTime(deadline.at));
  // Tempo absoluto (RN-23); horas para baixo para nunca prometer mais prazo do que há.
  const hours = Math.floor((Date.parse(deadline.at) - Date.parse(now)) / HOUR_MS);
  return PENDING_TEXTS.autoCancel(hours < 1 ? PENDING_TEXTS.lessThanOneHour : `${hours}h`);
}
