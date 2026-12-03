// Guardas das transições da fatia 2 (lançam DomainError).
import {
  MANUAL_MAX_MINUTES,
  MANUAL_STEP_MINUTES,
  type DentistAction,
} from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import type { AppointmentStatusName } from './statuses';

export interface AppointmentTimeState {
  status: AppointmentStatusName;
  startAt: Date;
}

/** RN-30: inteiro, múltiplo de MANUAL_STEP_MINUTES, 15..MANUAL_MAX_MINUTES, senão INVALID_DURATION. */
export function validateManualDuration(minutes: number): void {
  const valid =
    Number.isInteger(minutes) &&
    minutes % MANUAL_STEP_MINUTES === 0 &&
    minutes >= MANUAL_STEP_MINUTES &&
    minutes <= MANUAL_MAX_MINUTES;
  if (!valid) throw new DomainError('INVALID_DURATION');
}

/** RN-35: newStart <= now → START_IN_PAST. */
export function assertNewStartNotInPast(newStart: Date, now: Date): void {
  if (newStart <= now) throw new DomainError('START_IN_PAST');
}

/** Critério único de "já começou": startAt <= now. */
export function hasStarted(startAt: Date, now: Date): boolean {
  return startAt <= now;
}

// Status antes do tempo (CA-2.21): um cancelado já iniciado é INVALID_STATE.
function assertConfirmed(a: AppointmentTimeState): void {
  if (a.status !== 'CONFIRMED') {
    throw new DomainError('INVALID_STATE', { currentStatus: a.status });
  }
}

function assertConfirmedNotStarted(a: AppointmentTimeState, now: Date): void {
  assertConfirmed(a);
  if (hasStarted(a.startAt, now)) throw new DomainError('ALREADY_STARTED');
}

export function assertCanReschedule(
  a: AppointmentTimeState,
  newStart: Date,
  now: Date,
): void {
  assertConfirmedNotStarted(a, now);
  assertNewStartNotInPast(newStart, now);
}

export function assertCanDentistCancel(
  a: AppointmentTimeState,
  now: Date,
): void {
  assertConfirmedNotStarted(a, now);
}

export function assertCanMarkOutcome(a: AppointmentTimeState, now: Date): void {
  assertConfirmed(a);
  if (!hasStarted(a.startAt, now)) throw new DomainError('OUTCOME_TOO_EARLY');
}

export function assertCanEditContact(a: AppointmentTimeState, now: Date): void {
  assertConfirmedNotStarted(a, now);
}

export function allowedDentistActions(
  a: AppointmentTimeState,
  now: Date,
): DentistAction[] {
  if (a.status !== 'CONFIRMED') return [];
  return hasStarted(a.startAt, now)
    ? ['COMPLETE', 'NO_SHOW']
    : ['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT'];
}
