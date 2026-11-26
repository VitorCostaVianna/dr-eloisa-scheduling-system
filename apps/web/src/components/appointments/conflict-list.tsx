import type { ConflictDto } from '@sistema-agendamento/shared-types';
import { formatTimeRange } from '@/lib/clinic-time';

export interface ConflictListProps {
  /** Agendamentos que ocupam o intervalo (RN-33): da prévia ou do `details.conflicts` do 409. */
  conflicts: ConflictDto[];
}

/** "Conflita com {nome}, {HH:mm}–{HH:mm}" (horários no fuso da clínica). */
export function conflictText(conflict: ConflictDto): string {
  return `Conflita com ${conflict.patientName}, ${formatTimeRange(conflict.startAt, conflict.endAt)}`;
}

export function ConflictList({ conflicts }: ConflictListProps) {
  if (conflicts.length === 0) return null;
  return (
    <ul aria-label="Conflitos" className="flex flex-col gap-1 text-sm text-destructive">
      {conflicts.map((c) => (
        <li key={c.id} data-conflict-id={c.id}>
          {conflictText(c)}
        </li>
      ))}
    </ul>
  );
}
