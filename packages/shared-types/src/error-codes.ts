// Códigos das fatias 1 a 3; as fatias seguintes acrescentam (arquitetura §2.5).
export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'NOT_FOUND'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'PROCEDURE_NAME_TAKEN'
  | 'INVALID_DURATION'
  | 'PROCEDURE_INACTIVE'
  | 'NOT_A_HOLIDAY'
  | 'APPOINTMENT_OVERLAP'
  | 'INVALID_STATE'
  | 'BLOCK_AFFECTED_CHANGED'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'START_IN_PAST'
  | 'ALREADY_STARTED'
  | 'OUTCOME_TOO_EARLY'
  | 'INVALID_KEEP_IDS'
  | 'BLOCK_TOO_MANY_AFFECTED'
  | 'SLOT_UNAVAILABLE'
  | 'BOOKING_NOT_ALLOWED'
  | 'INVALID_LINK'
  | 'APPROVAL_EXPIRED'
  | 'CAPTCHA_FAILED';

export interface ApiErrorBody {
  statusCode: number;
  error: string;
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}
