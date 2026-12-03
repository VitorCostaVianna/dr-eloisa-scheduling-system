import type { ConflictRecord } from '../infra/appointment.repository';

/**
 * RN-33: horário e nome, só para a dentista autenticada (exceção do CLAUDE.md §4.1).
 * Nunca telefone, e-mail ou observação.
 */
export function toConflictDto(c: ConflictRecord) {
  return {
    id: c.id,
    startAt: c.startAt.toISOString(),
    endAt: c.endAt.toISOString(),
    patientName: c.contactName,
    status: c.status,
  };
}
