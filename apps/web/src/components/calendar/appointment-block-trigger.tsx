'use client';

import type { MouseEvent } from 'react';
import { useAppointmentDialog } from '@/components/appointments/appointment-dialog';

export interface AppointmentBlockTriggerProps {
  appointmentId: string;
  /**
   * 'HH:mm–HH:mm, nome, procedimento'. Vira o `title` (o hover mostra o nome inteiro, que o
   * bloco trunca) e o nome acessível "Abrir agendamento …" (encaixes no mesmo horário ficam
   * distinguíveis).
   */
  summary: string;
}

/**
 * Botão transparente sobre um bloco de agendamento: abre o detalhe. O bloco continua no
 * servidor (WeekView); só este botão é client. O bloco fica acima do WeekSlotPicker (z-10 > z-5)
 * e não é filho dele, então o clique não chega ao "Novo agendamento"; o stopPropagation garante
 * isso mesmo se a estrutura mudar.
 */
export function AppointmentBlockTrigger({ appointmentId, summary }: AppointmentBlockTriggerProps) {
  const dialog = useAppointmentDialog();
  if (!dialog) return null;
  const { openDetail } = dialog;

  function onClick(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    openDetail(appointmentId);
  }

  return (
    <button
      type="button"
      aria-label={`Abrir agendamento ${summary}`}
      title={summary}
      data-appointment-trigger={appointmentId}
      className="absolute inset-0 cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
      onClick={onClick}
    />
  );
}
