// RN-43.
import { hasStarted, pendingOutcome } from './appointment-rules';
import { overlaps, type Interval } from './intervals';
import type { AppointmentStatusName } from './statuses';

export interface BlockOccupant {
  id: string;
  status: string;
  start: Date;
  end: Date;
  /** Define o prazo de um PENDING (RN-26). */
  createdAt: Date;
}

const AFFECTABLE_STATUSES: readonly AppointmentStatusName[] = [
  'PENDING',
  'CONFIRMED',
];

/**
 * status em {PENDING, CONFIRMED}, start > now, intersecta [block); PENDING com prazo vencido
 * fica de fora (RN-26). Ids ordenados por start.
 */
export function affectedByBlock(
  block: Interval,
  occupants: readonly BlockOccupant[],
  now: Date,
): string[] {
  return occupants
    .filter(
      (o) =>
        (AFFECTABLE_STATUSES as readonly string[]).includes(o.status) &&
        !hasStarted(o.start, now) &&
        !(
          o.status === 'PENDING' &&
          pendingOutcome({ createdAt: o.createdAt, startAt: o.start }, now) !==
            'OPEN'
        ) &&
        overlaps(block, o),
    )
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .map((o) => o.id);
}

/** 1º keep fora de sentAffected → KEEP_NOT_SUBSET; 2º conjuntos diferentes → STALE; senão OK. */
export function validateKeepIds(
  affected: string[],
  sentAffected: string[],
  keep: string[],
): 'OK' | 'STALE' | 'KEEP_NOT_SUBSET' {
  const sent = new Set(sentAffected);
  if (keep.some((id) => !sent.has(id))) return 'KEEP_NOT_SUBSET';
  const current = new Set(affected);
  const same =
    current.size === sent.size && [...current].every((id) => sent.has(id));
  return same ? 'OK' : 'STALE';
}
