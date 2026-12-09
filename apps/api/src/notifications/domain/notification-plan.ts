// RN-60, RN-61, RN-37: quais e-mails cada evento gera.
import { isDentistKind, type NotificationKind } from './notification-kind';

export type PlanInput =
  | { event: 'requested' | 'rejected' | 'expired' | 'contact_updated' }
  | { event: 'confirmed'; via: 'DIRECT' | 'APPROVAL'; notifyPatient: boolean }
  | {
      event: 'cancelled';
      reason: 'PATIENT' | 'DENTIST' | 'BLOCK' | 'APPROVAL_TIMEOUT';
      notifyPatient: boolean;
    }
  | { event: 'rescheduled'; notifyPatient: boolean };

export function planNotifications(
  input: PlanInput,
  hasPatientEmail: boolean,
): NotificationKind[] {
  return kindsFor(input).filter(
    (kind) => hasPatientEmail || isDentistKind(kind),
  );
}

// `notifyPatient` só vale onde a dentista pode escolher (RN-37): marcação direta,
// cancelamento por ela e remarcação.
function kindsFor(input: PlanInput): NotificationKind[] {
  switch (input.event) {
    case 'requested':
      return ['request_received', 'dentist_new_request'];
    case 'rejected':
      return ['rejected'];
    case 'confirmed':
      if (input.via === 'APPROVAL') return ['confirmed'];
      return input.notifyPatient ? ['direct_booking'] : [];
    case 'cancelled':
      return cancelledKinds(input.reason, input.notifyPatient);
    case 'rescheduled':
      return input.notifyPatient ? ['rescheduled'] : [];
    case 'expired':
    case 'contact_updated':
      return [];
  }
}

function cancelledKinds(
  reason: Extract<PlanInput, { event: 'cancelled' }>['reason'],
  notifyPatient: boolean,
): NotificationKind[] {
  switch (reason) {
    case 'PATIENT':
      return ['patient_cancelled_confirmation', 'dentist_patient_cancelled'];
    case 'APPROVAL_TIMEOUT':
      // Também no T5b: a dentista não recebe "paciente cancelou" (RN-54).
      return ['cancelled_timeout'];
    case 'BLOCK':
      return ['cancelled_block'];
    case 'DENTIST':
      return notifyPatient ? ['cancelled_dentist'] : [];
  }
}
