import type { ApiErrorBody, ErrorCode } from '@sistema-agendamento/shared-types';

export const DEFAULT_ERROR_MESSAGE = 'Algo deu errado. Tente de novo.';

// Record: o compilador acusa código novo no shared-types sem mensagem aqui.
const MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_FAILED: 'Alguns dados estão inválidos. Confira os campos e tente de novo.',
  NOT_FOUND: 'Não encontramos o que você procurou.',
  UNSUPPORTED_MEDIA_TYPE: 'O formato dos dados enviados não é aceito.',
  PROCEDURE_NAME_TAKEN: 'Já existe um procedimento com esse nome.',
  INVALID_DURATION: 'A duração deve ser um múltiplo de 15 minutos, dentro do limite permitido.',
  PROCEDURE_INACTIVE: 'Esse procedimento está inativo.',
  NOT_A_HOLIDAY: 'Esse dia não é um feriado.',
  APPOINTMENT_OVERLAP: 'Esse horário conflita com outro agendamento.',
  INVALID_STATE: 'Esse agendamento mudou enquanto você editava. Atualize a agenda.',
  BLOCK_AFFECTED_CHANGED: 'A lista de agendamentos afetados mudou. Revise antes de confirmar.',
  IDEMPOTENCY_KEY_REUSED: 'Esse envio já foi usado com outros dados. Recarregue o formulário.',
  START_IN_PAST: 'Não é possível marcar ou mover para um horário que já passou.',
  ALREADY_STARTED: 'Esse atendimento já começou; a ação não está mais disponível.',
  OUTCOME_TOO_EARLY: 'Só dá para marcar concluído ou falta depois do início.',
  INVALID_KEEP_IDS: 'Seleção de agendamentos a manter inválida. Abra a prévia de novo.',
  BLOCK_TOO_MANY_AFFECTED: 'Esse bloqueio afeta agendamentos demais. Divida-o em períodos menores.',
  SLOT_UNAVAILABLE: 'Esse horário acabou de ser ocupado. Escolha outro.',
  // Reserva: o texto com o telefone vem da API (ver readApiError).
  BOOKING_NOT_ALLOWED:
    'Não foi possível concluir seu pedido pelo site. Entre em contato com a clínica por telefone.',
  INVALID_LINK: 'Link inválido.',
  APPROVAL_EXPIRED: 'O prazo para decidir esse pedido já passou. Atualize a lista.',
  CAPTCHA_FAILED: 'Não conseguimos confirmar que você não é um robô. Tente de novo.',
};

/** Mensagem pt-BR para cada ErrorCode; desconhecido/ausente -> DEFAULT_ERROR_MESSAGE. */
export function messageFor(code: string | undefined): string {
  if (code !== undefined && Object.hasOwn(MESSAGES, code)) return MESSAGES[code as ErrorCode];
  return DEFAULT_ERROR_MESSAGE;
}

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(MESSAGES, value);
}

/** Extrai o `code` de um corpo ApiErrorBody; qualquer outra coisa (HTML, vazio) -> undefined. */
export function parseErrorCode(body: unknown): ErrorCode | undefined {
  const code = (body as Partial<ApiErrorBody> | null)?.code;
  return isErrorCode(code) ? code : undefined;
}

/** Lê o corpo de erro da API de uma Response não-ok, sem nunca lançar. */
export async function readApiError(
  res: Response,
): Promise<{ code?: ErrorCode; message: string }> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { message: DEFAULT_ERROR_MESSAGE };
  }
  const code = parseErrorCode(body);
  if (!code) return { message: DEFAULT_ERROR_MESSAGE };
  // Exceção da arquitetura 2.5: a frase da RN-18 traz o telefone da clínica, que só a API sabe.
  if (code === 'BOOKING_NOT_ALLOWED') {
    const { message } = body as Partial<ApiErrorBody>;
    if (typeof message === 'string' && message.trim() !== '') return { code, message };
  }
  return { code, message: messageFor(code) };
}
