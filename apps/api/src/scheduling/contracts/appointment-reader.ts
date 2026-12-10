// Porta de leitura do agendamento para outros módulos (arquitetura §2.4, ADR-C 8). Objetos
// simples, sem tipos do Prisma.
export interface AppointmentSnapshot {
  id: string;
  status: string;
  startAt: Date;
  endAt: Date;
  contactName: string;
  contactEmail: string | null;
  procedureName: string | null;
  cancellationToken: string | null;
  rejectionMessage: string | null;
  suggestedStartAt: Date | null;
}

export interface AppointmentReader {
  /** `null` se o agendamento não existe (inclusive já expurgado). */
  getSnapshot(id: string): Promise<AppointmentSnapshot | null>;
  /** Só `CONFIRMED`, com `from <= startAt <= to`, por `startAt`. */
  listConfirmedStartingBetween(
    from: Date,
    to: Date,
  ): Promise<AppointmentSnapshot[]>;
}

export const APPOINTMENT_READER = Symbol('APPOINTMENT_READER');
