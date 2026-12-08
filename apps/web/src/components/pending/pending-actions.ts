import type {
  ErrorCode,
  PatientSummaryDto,
  RejectBatchRequest,
  RejectBatchResponse,
  UpdatePatientRequest,
} from '@sistema-agendamento/shared-types';
import { apiFetch } from '@/lib/api-client';
import { DEFAULT_ERROR_MESSAGE, readApiError } from '@/lib/api-errors';

type Failure = { ok: false; code?: ErrorCode; message: string };

export type RejectBatchResult = { ok: true; response: RejectBatchResponse } | Failure;
export type UpdatePatientResult = { ok: true; patient: PatientSummaryDto } | Failure;

async function send<T>(
  path: string,
  method: string,
  body: unknown,
): Promise<{ ok: true; data: T } | Failure> {
  try {
    const res = await apiFetch(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return { ok: false, ...(await readApiError(res)) };
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, message: DEFAULT_ERROR_MESSAGE };
  }
}

/** POST /appointments/reject-batch; nunca lança por erro HTTP ou de rede. */
export async function sendRejectBatch(ids: string[]): Promise<RejectBatchResult> {
  const body: RejectBatchRequest = { ids };
  const result = await send<RejectBatchResponse>('/appointments/reject-batch', 'POST', body);
  return result.ok ? { ok: true, response: result.data } : result;
}

/** PATCH /patients/:id (RN-15); nunca lança por erro HTTP ou de rede. */
export async function sendPatientUpdate(
  patientId: string,
  body: UpdatePatientRequest,
): Promise<UpdatePatientResult> {
  const result = await send<PatientSummaryDto>(`/patients/${patientId}`, 'PATCH', body);
  return result.ok ? { ok: true, patient: result.data } : result;
}
