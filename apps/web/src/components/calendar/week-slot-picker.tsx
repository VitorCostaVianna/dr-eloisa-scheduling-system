'use client';

import type { MouseEvent } from 'react';
import { MANUAL_STEP_MINUTES } from '@sistema-agendamento/shared-types';
import { useAppointmentDialog } from '@/components/appointments/appointment-dialog';
import { formatMinuteOfDay } from '@/lib/clinic-time';

export interface WeekSlotPickerProps {
  /** Dia da coluna, 'YYYY-MM-DD' no fuso da clínica. */
  date: string;
  /** Minuto local do topo da grade (ex.: 7*60). */
  firstMinute: number;
  /** Minuto local do fim da grade, exclusivo (ex.: 19*60). */
  lastMinute: number;
}

/**
 * 'HH:mm' do clique a `offsetY` px do topo de uma coluna de `heightPx` px que cobre
 * [firstMinute, lastMinute), arredondado para baixo a 15 min (MANUAL_STEP_MINUTES).
 */
export function slotTimeAt(
  offsetY: number,
  heightPx: number,
  firstMinute: number,
  lastMinute: number,
): string {
  const span = lastMinute - firstMinute;
  const raw = heightPx > 0 ? (offsetY / heightPx) * span : 0;
  const stepped = Math.floor(raw / MANUAL_STEP_MINUTES) * MANUAL_STEP_MINUTES;
  const clamped = Math.min(Math.max(stepped, 0), span - MANUAL_STEP_MINUTES);
  return formatMinuteOfDay(firstMinute + clamped);
}

/**
 * Área clicável sobre a coluna de um dia: abre o diálogo de marcação com a data e a hora do
 * clique. Fica acima de faixas e bloqueios e abaixo dos agendamentos (z-10). É só atalho de
 * mouse (aria-hidden): pelo teclado, o caminho é o botão "Novo agendamento".
 */
export function WeekSlotPicker({ date, firstMinute, lastMinute }: WeekSlotPickerProps) {
  const dialog = useAppointmentDialog();
  if (!dialog) return null;
  const { openNew } = dialog;

  function onClick(event: MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const time = slotTimeAt(event.clientY - rect.top, rect.height, firstMinute, lastMinute);
    openNew({ date, time });
  }

  return (
    <div
      aria-hidden="true"
      data-slot-picker={date}
      data-first-minute={firstMinute}
      data-last-minute={lastMinute}
      className="absolute inset-0 z-[5] cursor-pointer"
      onClick={onClick}
    />
  );
}
