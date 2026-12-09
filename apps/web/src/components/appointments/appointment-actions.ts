import type {
  AppointmentDto,
  ApproveRequest,
  AppointmentStatusName,
  CancelAppointmentRequest,
  ConflictDto,
  EditContactRequest,
  ErrorCode,
  RejectRequest,
  RescheduleAppointmentRequest,
} from '@sistema-agendamento/shared-types';
import { apiFetch } from '@/lib/api-client';
import { DEFAULT_ERROR_MESSAGE, messageFor, parseErrorCode } from '@/lib/api-errors';

/** Rótulo pt-BR de cada status no detalhe. */
export const APPOINTMENT_STATUS_LABEL: Record<AppointmentStatusName, string> = {
  PENDING: 'Pendente de confirmação',
  CONFIRMED: 'Confirmado',
  COMPLETED: 'Concluído',
  NO_SHOW: 'Faltou',
  CANCELLED: 'Cancelado',
  REJECTED: 'Recusado',
  EXPIRED: 'Expirado',
};

/** Pedido de uma ação do painel sobre um agendamento (uma rota da API cada). */
export type AppointmentActionRequest =
  | { kind: 'RESCHEDULE'; body: RescheduleAppointmentRequest } // PATCH /appointments/:id/schedule
  | { kind: 'EDIT_CONTACT'; body: EditContactRequest } // PATCH /appointments/:id/contact
  | { kind: 'CANCEL'; body: CancelAppointmentRequest } // POST /appointments/:id/cancel
  | { kind: 'APPROVE'; body: ApproveRequest } // POST /appointments/:id/approve
  | { kind: 'REJECT'; body: RejectRequest } // POST /appointments/:id/reject
  | { kind: 'COMPLETE' } // POST /appointments/:id/complete (corpo vazio)
  | { kind: 'NO_SHOW' }; // POST /appointments/:id/no-show (corpo vazio)

export type AppointmentActionResult =
  | { ok: true; appointment: AppointmentDto }
  | {
      ok: false;
      code?: ErrorCode;
      /** Mensagem pt-BR de `api-errors`. */
      message: string;
      /** 409 INVALID_STATE: `details.currentStatus`. */
      currentStatus?: AppointmentStatusName;
      /** 409 APPOINTMENT_OVERLAP (remarcação): `details.conflicts`. */
      conflicts?: ConflictDto[];
    };

const ROUTES: Record<AppointmentActionRequest['kind'], { method: string; suffix: string }> = {
  RESCHEDULE: { method: 'PATCH', suffix: 'schedule' },
  EDIT_CONTACT: { method: 'PATCH', suffix: 'contact' },
  CANCEL: { method: 'POST', suffix: 'cancel' },
  APPROVE: { method: 'POST', suffix: 'approve' },
  REJECT: { method: 'POST', suffix: 'reject' },
  COMPLETE: { method: 'POST', suffix: 'complete' },
  NO_SHOW: { method: 'POST', suffix: 'no-show' },
};

/**
 * Códigos que dizem "o agendamento não está mais como a tela mostra" (outra aba agiu, o
 * horário de início passou ou o prazo do pedido venceu): a tela relê o detalhe em vez de
 * calcular o novo estado.
 */
const STALE_STATE_CODES: readonly ErrorCode[] = [
  'INVALID_STATE',
  'ALREADY_STARTED',
  'OUTCOME_TOO_EARLY',
  'APPROVAL_EXPIRED',
];

export function isStaleStateError(code: ErrorCode | undefined): boolean {
  return code !== undefined && STALE_STATE_CODES.includes(code);
}

/** Lê o detalhe (`GET /appointments/:id`); null se a API não respondeu ok. */
export async function fetchAppointmentDetail(id: string): Promise<AppointmentDto | null> {
  try {
    const res = await apiFetch(`/appointments/${id}`);
    if (!res.ok) return null;
    return (await res.json()) as AppointmentDto;
  } catch {
    return null;
  }
}

/** Envia uma ação e traduz a resposta; nunca lança por erro HTTP ou de rede. */
export async function sendAppointmentAction(
  id: string,
  request: AppointmentActionRequest,
): Promise<AppointmentActionResult> {
  const { method, suffix } = ROUTES[request.kind];
  // Concluído/faltou: corpo vazio por contrato ({}), como JSON para o validador da API.
  const body = 'body' in request ? request.body : {};
  try {
    const res = await apiFetch(`/appointments/${id}/${suffix}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true, appointment: (await res.json()) as AppointmentDto };
    const error: unknown = await res.json().catch(() => undefined);
    const code = parseErrorCode(error);
    const details = (error as { details?: { currentStatus?: unknown; conflicts?: unknown } })
      ?.details;
    return {
      ok: false,
      ...(code ? { code } : {}),
      message: messageFor(code),
      ...(typeof details?.currentStatus === 'string'
        ? { currentStatus: details.currentStatus as AppointmentStatusName }
        : {}),
      ...(Array.isArray(details?.conflicts) ? { conflicts: details.conflicts as ConflictDto[] } : {}),
    };
  } catch {
    return { ok: false, message: DEFAULT_ERROR_MESSAGE };
  }
}
