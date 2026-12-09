import { STATUS_CODES } from 'node:http';
import type {
  ApiErrorBody,
  ErrorCode,
} from '@sistema-agendamento/shared-types';
import {
  bookingNotAllowedMessage,
  ERROR_MESSAGE,
  ERROR_STATUS,
} from './error-codes';

export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(code);
    this.name = 'DomainError';
  }
}

export function errorBody(
  code: ErrorCode,
  details?: Record<string, unknown>,
): ApiErrorBody {
  const statusCode = ERROR_STATUS[code];
  return {
    statusCode,
    error: STATUS_CODES[statusCode] ?? 'Error',
    code,
    // CLINIC_PHONE lido a cada resposta: é configuração, não estado, e assim o teste troca.
    message:
      code === 'BOOKING_NOT_ALLOWED'
        ? bookingNotAllowedMessage(process.env.CLINIC_PHONE)
        : ERROR_MESSAGE[code],
    ...(details ? { details } : {}),
  };
}
