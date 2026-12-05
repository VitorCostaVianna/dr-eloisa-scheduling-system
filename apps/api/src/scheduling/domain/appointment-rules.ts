// Prazos e guardas das transições (as guardas lançam DomainError).
import {
  MANUAL_MAX_MINUTES,
  MANUAL_STEP_MINUTES,
  type CancelReasonName,
  type DentistAction,
} from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import type { AppointmentStatusName } from './statuses';

// Antecedência do prazo de aprovação, em tempo absoluto (RN-23).
const APPROVAL_LEAD_MS = 24 * 60 * 60 * 1000;

export interface AppointmentTimeState {
  status: AppointmentStatusName;
  startAt: Date;
}

export interface PendingTimes {
  createdAt: Date;
  startAt: Date;
}

// createdAt só importa para PENDING (RN-23 a RN-26).
export type RequestTimeState = AppointmentTimeState & PendingTimes;

export type PendingOutcome = 'OPEN' | 'APPROVAL_TIMEOUT' | 'EXPIRED';

export type PatientCancelPath = 'T5' | 'T5b' | 'T10' | 'DENIED';

export interface EffectiveStatus {
  status: AppointmentStatusName;
  cancelReason?: CancelReasonName;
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

export function assertCanEditContact(a: RequestTimeState, now: Date): void {
  if (a.status === 'PENDING') return assertWithinDeadline(a, now);
  assertConfirmedNotStarted(a, now);
}

export function allowedDentistActions(
  a: RequestTimeState,
  now: Date,
): DentistAction[] {
  if (a.status === 'PENDING') {
    return pendingOutcome(a, now) === 'OPEN'
      ? ['APPROVE', 'REJECT', 'EDIT_CONTACT']
      : [];
  }
  if (a.status !== 'CONFIRMED') return [];
  return hasStarted(a.startAt, now)
    ? ['COMPLETE', 'NO_SHOW']
    : ['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT'];
}

/** Prazo de aprovação: startAt − 24h, tempo absoluto (RN-23). */
export function approvalDeadline(startAt: Date): Date {
  return new Date(startAt.getTime() - APPROVAL_LEAD_MS);
}

/** createdAt >= approvalDeadline(startAt) (RN-24). */
export function isLastMinuteRequest(createdAt: Date, startAt: Date): boolean {
  return createdAt >= approvalDeadline(startAt);
}

/**
 * O mesmo prazo de pendingOutcome como limite de `startAt` no WHERE do UPDATE (arquitetura
 * 2.8): `startAt > limite` equivale a "pedido ainda aberto em `now`". createdAt e startAt de
 * um PENDING não mudam (RN-22), então ler a linha para escolher o limite é seguro.
 */
export function openRequestStartBound(
  a: PendingTimes,
  now: Date,
): { gt: Date } {
  return {
    gt: isLastMinuteRequest(a.createdAt, a.startAt)
      ? now
      : new Date(now.getTime() + APPROVAL_LEAD_MS),
  };
}

/**
 * Complemento, no WHERE de T5b/T6, para o pedido que não é em cima da hora:
 * `startAt <= limite` equivale a "prazo de 24h vencido em `now`" (RN-23).
 */
export function timedOutStartBound(now: Date): { lte: Date } {
  return { lte: new Date(now.getTime() + APPROVAL_LEAD_MS) };
}

/** Desfecho de um PENDING em `now`; vale a regra que venceu primeiro (RN-23 a RN-25). */
export function pendingOutcome(a: PendingTimes, now: Date): PendingOutcome {
  if (isLastMinuteRequest(a.createdAt, a.startAt)) {
    return hasStarted(a.startAt, now) ? 'EXPIRED' : 'OPEN';
  }
  return now >= approvalDeadline(a.startAt) ? 'APPROVAL_TIMEOUT' : 'OPEN';
}

/** Estado que o paciente vê, mesmo sem o job ter rodado (RN-54). */
export function effectiveStatus(
  a: RequestTimeState & { cancelReason?: CancelReasonName | null },
  now: Date,
): EffectiveStatus {
  if (a.status === 'PENDING') {
    const outcome = pendingOutcome(a, now);
    if (outcome === 'APPROVAL_TIMEOUT') {
      return { status: 'CANCELLED', cancelReason: 'APPROVAL_TIMEOUT' };
    }
    return { status: outcome === 'EXPIRED' ? 'EXPIRED' : 'PENDING' };
  }
  return {
    status: a.status,
    ...(a.cancelReason ? { cancelReason: a.cancelReason } : {}),
  };
}

/** Transição do cancelamento pelo link: T5, T5b, T10 ou negado (RN-50, RN-54). */
export function patientCancelPath(
  a: RequestTimeState,
  now: Date,
): PatientCancelPath {
  if (a.status === 'PENDING') {
    const outcome = pendingOutcome(a, now);
    if (outcome === 'OPEN') return 'T5';
    return outcome === 'APPROVAL_TIMEOUT' ? 'T5b' : 'DENIED';
  }
  return a.status === 'CONFIRMED' && !hasStarted(a.startAt, now)
    ? 'T10'
    : 'DENIED';
}

// O status gravado ainda é PENDING: o job pode não ter rodado (RN-26).
function assertWithinDeadline(a: RequestTimeState, now: Date): void {
  if (pendingOutcome(a, now) !== 'OPEN') {
    throw new DomainError('APPROVAL_EXPIRED', { currentStatus: a.status });
  }
}

function assertOpenRequest(a: RequestTimeState, now: Date): void {
  if (a.status !== 'PENDING') {
    throw new DomainError('INVALID_STATE', { currentStatus: a.status });
  }
  assertWithinDeadline(a, now);
}

/** Não PENDING → INVALID_STATE; prazo vencido → APPROVAL_EXPIRED (RN-26). */
export function assertCanApprove(a: RequestTimeState, now: Date): void {
  assertOpenRequest(a, now);
}

/** Mesmas condições de assertCanApprove (RN-26). */
export function assertCanReject(a: RequestTimeState, now: Date): void {
  assertOpenRequest(a, now);
}
