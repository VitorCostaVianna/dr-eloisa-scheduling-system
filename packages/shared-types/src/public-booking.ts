// Contratos da fatia 3: pedido online, cancelamento pelo link e decisão da dentista sobre
// pedidos (arquitetura §5).
import type { AppointmentStatusName, CancelReasonName } from './appointments';
import type { ErrorCode } from './error-codes';

/** POST /public/appointments (T1). */
export interface PublicBookingRequest {
  idempotencyKey: string; // UUID (RN-17)
  startAt: string; // ISO com Z/offset
  serviceId?: string; // omitido = sem procedimento
  name: string;
  phone: string; // BR válido
  email: string; // obrigatório só no pedido público (RN-10)
  notes?: string;
  captchaToken: string;
  website: string; // honeypot: o formulário manda '' (CA-3.23)
}

export interface PublicBookingResponse {
  id: string;
  status: 'PENDING';
  startAt: string;
  endAt: string;
  cancellationToken: string;
}

/** Corpo de POST /public/cancellation/lookup e /confirm: o token vai no corpo, nunca na URL. */
export interface CancellationTokenRequest {
  token: string; // 1..CANCELLATION_TOKEN_MAX, sem validar formato (CA-3.20)
}

/** POST /public/cancellation/lookup: estado efetivo, sem nome, telefone ou e-mail (CA-3.21). */
export interface CancellationLookupResponse {
  startAt: string;
  endAt: string;
  procedureName: string | null;
  status: AppointmentStatusName;
  cancelReason?: CancelReasonName;
  canCancel: boolean;
}

/** POST /public/cancellation/confirm. */
export interface CancellationConfirmResponse {
  status: 'CANCELLED';
  cancelReason: CancelReasonName;
}

export interface ApproveRequest {
  serviceId?: string;
  durationMinutes?: number;
}

export interface RejectRequest {
  rejectionMessage?: string; // até REJECTION_MESSAGE_MAX
  suggestedStartAt?: string; // ISO com Z/offset; só informativa
}

/** POST /appointments/reject-batch: 1 a REJECT_BATCH_MAX ids, sem justificativa nem sugestão. */
export interface RejectBatchRequest {
  ids: string[];
}

/** Cada id é decidido sozinho: os recusados e os pulados, com o motivo. */
export interface RejectBatchResponse {
  rejected: string[];
  skipped: { id: string; code: ErrorCode }[];
}

/** GET /appointments/pending/count (CA-3.22). */
export interface PendingCountResponse {
  count: number;
}

export interface PendingAppointmentDto {
  id: string;
  startAt: string;
  endAt: string;
  createdAt: string;
  serviceId: string | null;
  procedureName: string | null;
  contactName: string;
  deadline: { kind: 'AUTO_CANCEL' | 'EXPIRES'; at: string };
  differs: { name: boolean; email: boolean }; // RN-15
}
