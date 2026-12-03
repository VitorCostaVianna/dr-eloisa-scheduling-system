import type { SlotWarningDto } from '@sistema-agendamento/shared-types';
import { formatClinicTime } from '@/lib/clinic-time';

export interface SlotWarningsProps {
  /** Avisos de encaixe da prévia (RN-34). Não bloqueiam o envio. */
  warnings: SlotWarningDto[];
}

/**
 * Texto pt-BR de um aviso de encaixe: "Fora do horário de atendimento", "Dia de feriado: {nome}",
 * "Dentro do bloqueio das {HH:mm} às {HH:mm}{ — motivo}".
 */
export function warningText(warning: SlotWarningDto): string {
  switch (warning.kind) {
    case 'OUTSIDE_WORKING_HOURS':
      return 'Fora do horário de atendimento';
    case 'HOLIDAY':
      return `Dia de feriado: ${warning.holidayName}`;
    case 'IN_BLOCK': {
      const range = `Dentro do bloqueio das ${formatClinicTime(warning.startAt)} às ${formatClinicTime(warning.endAt)}`;
      return warning.reason ? `${range} — ${warning.reason}` : range;
    }
  }
}

export function SlotWarnings({ warnings }: SlotWarningsProps) {
  if (warnings.length === 0) return null;
  return (
    <ul aria-label="Avisos do horário" className="flex flex-col gap-1 text-sm text-amber-800">
      {warnings.map((w, i) => (
        <li key={`${w.kind}-${i}`} data-kind={w.kind}>
          {warningText(w)}
        </li>
      ))}
    </ul>
  );
}
