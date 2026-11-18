// Contratos de evento do módulo de agendamento (arquitetura §2.4). Arquivo único, com os
// eventos das fatias 3–4 também. Payloads sem dado pessoal: o listener lê o resto pelo
// AppointmentReader. Emitir com emitAsync DEPOIS do commit, nunca dentro da transação.
export const AppointmentEvents = {
  Requested: 'appointment.requested', // T1
  Confirmed: 'appointment.confirmed', // T2, T3
  Rejected: 'appointment.rejected', // T4
  Cancelled: 'appointment.cancelled', // T5, T5b, T6, T7, T10, T11
  Expired: 'appointment.expired', // T8
  Rescheduled: 'appointment.rescheduled', // T9 (remarcar e redimensionar: evento único)
  ContactUpdated: 'appointment.contact_updated', // T13 (nenhum e-mail)
} as const;
// T12 e T14 não emitem evento.

interface Base {
  appointmentId: string;
  /** AppointmentEvent.id da mesma transação: base do dedupeKey. */
  auditEventId: string;
  /** ISO UTC, do Clock. */
  occurredAt: string;
  actor: 'PATIENT' | 'DENTIST' | 'SYSTEM';
}

export type AppointmentRequested = Base;

export interface AppointmentConfirmed extends Base {
  via: 'DIRECT' | 'APPROVAL';
  notifyPatient: boolean;
}

/** Texto/sugestão lidos no envio. */
export type AppointmentRejected = Base;

export interface AppointmentCancelled extends Base {
  /** T5b chega como actor SYSTEM + APPROVAL_TIMEOUT. */
  reason: 'PATIENT' | 'DENTIST' | 'BLOCK' | 'APPROVAL_TIMEOUT';
  previousStatus: 'PENDING' | 'CONFIRMED';
  /** false só em DENTIST com a caixa desmarcada. */
  notifyPatient: boolean;
}

export type AppointmentExpired = Base;

export interface AppointmentRescheduled extends Base {
  from: { startAt: string; endAt: string };
  to: { startAt: string; endAt: string };
  notifyPatient: boolean;
}

export type AppointmentContactUpdated = Base;
