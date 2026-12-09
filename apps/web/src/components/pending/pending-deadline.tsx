import type { PendingAppointmentDto } from '@sistema-agendamento/shared-types';
import { deadlineText } from './deadline-text';

export interface PendingDeadlineProps {
  deadline: PendingAppointmentDto['deadline'];
  /** Instante ISO lido na borda (a página). */
  now: string;
}

/** Linha do prazo, na lista e no detalhe do pedido. */
export function PendingDeadline({ deadline, now }: PendingDeadlineProps) {
  return <p className="text-sm font-medium text-amber-800">{deadlineText(deadline, now)}</p>;
}
