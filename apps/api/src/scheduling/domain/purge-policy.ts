// RN-70, RN-71: expurgo de pedidos encerrados.
import type { AppointmentStatusName } from './statuses';

// Retenção dos encerrados (RN-70).
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export const PURGEABLE_STATUSES = [
  'REJECTED',
  'CANCELLED',
  'EXPIRED',
] as const satisfies readonly AppointmentStatusName[];

/** now − 7 dias, tempo absoluto; expurga quem tem closedAt <= cutoff. */
export function purgeCutoff(now: Date): Date {
  return new Date(now.getTime() - RETENTION_MS);
}
