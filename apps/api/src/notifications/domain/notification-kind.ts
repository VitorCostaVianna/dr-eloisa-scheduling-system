// Tipos de e-mail, com os nomes da spec 6.8 (arquitetura §2.10).
export type NotificationKind =
  | 'request_received'
  | 'dentist_new_request'
  | 'confirmed'
  | 'direct_booking'
  | 'rejected'
  | 'cancelled_timeout'
  | 'cancelled_block'
  | 'cancelled_dentist'
  | 'patient_cancelled_confirmation'
  | 'dentist_patient_cancelled'
  | 'rescheduled'
  | 'reminder';

/** E-mail destinado à dentista (RN-61); os demais vão para o paciente. */
export function isDentistKind(kind: NotificationKind): boolean {
  return kind === 'dentist_new_request' || kind === 'dentist_patient_cancelled';
}
