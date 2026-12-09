import type { DentistAction } from './scheduling';

export type AppointmentStatusName =
  | 'PENDING'
  | 'CONFIRMED'
  | 'COMPLETED'
  | 'NO_SHOW'
  | 'CANCELLED'
  | 'REJECTED'
  | 'EXPIRED';

export type CancelReasonName =
  | 'PATIENT'
  | 'DENTIST'
  | 'BLOCK'
  | 'APPROVAL_TIMEOUT';

export interface CreateAppointmentRequest {
  idempotencyKey: string; // UUID, obrigatória (400 sem ela)
  startAt: string; // ISO com Z/offset
  serviceId?: string; // ativo; senão 422 PROCEDURE_INACTIVE
  durationMinutes?: number; // omitido → do procedimento, ou 30 sem procedimento
  name: string;
  phone: string; // BR válido
  email?: string | null;
  notes?: string | null;
  notifyPatient: boolean; // RN-37
}

export interface RescheduleAppointmentRequest {
  startAt: string; // ISO com Z/offset
  durationMinutes: number; // 15..480 (domínio, 422 INVALID_DURATION)
  serviceId?: string | null; // omitido = mantém; null = sem procedimento; outro id = precisa estar ativo
  notifyPatient: boolean; // RN-37
}

export interface CancelAppointmentRequest {
  notifyPatient: boolean; // RN-37
}

// Sem phone (RN-38). Corpo sem nenhum dos três campos → 400 VALIDATION_FAILED.
export interface EditContactRequest {
  contactName?: string; // NAME_MIN..NAME_MAX, sem controle
  contactEmail?: string | null; // null ou '' = remover
  notes?: string | null; // null = remover
}

export interface PatientSummaryDto {
  id: string;
  name: string;
  phone: string;
  email: string | null;
}

export interface AppointmentDto {
  id: string;
  status: AppointmentStatusName;
  source: 'PUBLIC' | 'DENTIST';
  startAt: string;
  endAt: string;
  serviceId: string | null;
  procedureName: string | null;
  contactName: string;
  contactEmail: string | null;
  notes: string | null;
  patient: PatientSummaryDto;
  patientDiffers: { name: boolean; email: boolean }; // RN-15
  confirmedAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  closedAt: string | null;
  allowedActions: DentistAction[];
}

export interface AppointmentPreviewRequest {
  startAt: string;
  durationMinutes: number;
  excludeAppointmentId?: string;
}

export interface ConflictDto {
  id: string;
  startAt: string;
  endAt: string;
  patientName: string;
  status: string;
}

export type SlotWarningDto =
  | { kind: 'OUTSIDE_WORKING_HOURS' }
  | { kind: 'HOLIDAY'; holidayName: string }
  | {
      kind: 'IN_BLOCK';
      blockId: string;
      reason: string | null;
      startAt: string;
      endAt: string;
    };

export interface AppointmentPreviewResponse {
  startAt: string;
  endAt: string;
  warnings: SlotWarningDto[];
  conflicts: ConflictDto[];
}

export interface PatientLookupRequest {
  phone: string;
}

/** PATCH /patients/:id (RN-15). Sem phone; não altera agendamentos. Resposta: PatientSummaryDto. */
export interface UpdatePatientRequest {
  name?: string; // NAME_MIN..NAME_MAX, sem controle
  email?: string | null; // null ou '' = remover
}

export interface PatientLookupResponse {
  patient: PatientSummaryDto | null;
}
