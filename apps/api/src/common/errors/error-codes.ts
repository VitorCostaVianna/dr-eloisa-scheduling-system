import type { ErrorCode } from '@sistema-agendamento/shared-types';

export const ERROR_STATUS: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  UNSUPPORTED_MEDIA_TYPE: 415,
  PROCEDURE_NAME_TAKEN: 409,
  INVALID_DURATION: 422,
  PROCEDURE_INACTIVE: 422,
  NOT_A_HOLIDAY: 422,
  APPOINTMENT_OVERLAP: 409,
  INVALID_STATE: 409,
  BLOCK_AFFECTED_CHANGED: 409,
  IDEMPOTENCY_KEY_REUSED: 422,
  START_IN_PAST: 422,
  ALREADY_STARTED: 422,
  OUTCOME_TOO_EARLY: 422,
  INVALID_KEEP_IDS: 422,
  BLOCK_TOO_MANY_AFFECTED: 422,
  SLOT_UNAVAILABLE: 409,
  BOOKING_NOT_ALLOWED: 422,
  INVALID_LINK: 404,
  APPROVAL_EXPIRED: 409,
  CAPTCHA_FAILED: 422,
};

/**
 * Frase da RN-18. A única mensagem que leva um dado de configuração (o telefone da clínica,
 * `CLINIC_PHONE`); nunca leva nada digitado por quem chamou.
 */
export function bookingNotAllowedMessage(clinicPhone?: string): string {
  const phone = clinicPhone?.trim();
  const contact = phone ? `pelo telefone ${phone}` : 'por telefone';
  return `Não foi possível concluir seu pedido pelo site. Entre em contato com a clínica ${contact}.`;
}

// Mensagens fixas: nunca interpolam dado digitado (nada de dado pessoal em erro).
export const ERROR_MESSAGE: Record<ErrorCode, string> = {
  VALIDATION_FAILED: 'Dados inválidos.',
  NOT_FOUND: 'Registro não encontrado.',
  UNSUPPORTED_MEDIA_TYPE: 'Tipo de conteúdo não suportado.',
  PROCEDURE_NAME_TAKEN: 'Já existe um procedimento ativo com esse nome.',
  INVALID_DURATION: 'Duração inválida.',
  PROCEDURE_INACTIVE: 'Procedimento indisponível.',
  NOT_A_HOLIDAY: 'A data informada não é um feriado.',
  APPOINTMENT_OVERLAP: 'Esse horário conflita com outro agendamento.',
  INVALID_STATE: 'O agendamento mudou e a ação não é mais possível.',
  BLOCK_AFFECTED_CHANGED: 'A lista de agendamentos afetados mudou.',
  IDEMPOTENCY_KEY_REUSED: 'Essa chave de envio já foi usada com outros dados.',
  START_IN_PAST: 'O horário informado já passou.',
  ALREADY_STARTED: 'O atendimento já começou.',
  OUTCOME_TOO_EARLY: 'O desfecho só pode ser registrado depois do início.',
  INVALID_KEEP_IDS: 'A seleção de agendamentos a manter é inválida.',
  BLOCK_TOO_MANY_AFFECTED:
    'Esse bloqueio afeta agendamentos demais. Divida-o em períodos menores.',
  SLOT_UNAVAILABLE: 'Esse horário não está disponível.',
  // Texto sem telefone; `errorBody` troca pelo texto com CLINIC_PHONE.
  BOOKING_NOT_ALLOWED: bookingNotAllowedMessage(),
  INVALID_LINK: 'Link inválido.',
  APPROVAL_EXPIRED: 'O prazo para decidir esse pedido já passou.',
  CAPTCHA_FAILED: 'Não foi possível validar a verificação anti-robô.',
};
