// Porta de e-mail (arquitetura §2.10, CA-4.20). O remetente é configuração do adaptador.
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo: string;
  idempotencyKey: string;
}

export interface EmailSender {
  /** Rejeita com `EmailSendError` em qualquer falha, inclusive timeout. */
  send(message: EmailMessage): Promise<void>;
}

export const EMAIL_SENDER = Symbol('EMAIL_SENDER');

/** Só o status HTTP (`null` sem resposta): nada de endereço, corpo ou chave no erro. */
export class EmailSendError extends Error {
  constructor(readonly status: number | null) {
    super(`email_send_failed:${status ?? 'no_response'}`);
    this.name = 'EmailSendError';
  }
}

/** Prazo de uma tentativa de envio, para o job não ficar preso num provedor mudo. */
export const EMAIL_TIMEOUT_MS = 10_000;

/** Injeção dos adaptadores HTTP. Em produção vale o padrão: `fetch` global e 10 s. */
export interface HttpSenderOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * POST JSON dos adaptadores HTTP. O prazo vale para a resposta inteira; redirecionamento
 * conta como falha. O erro original e o corpo da resposta são descartados: podem repetir
 * endereço, conteúdo ou chave, e o erro vai para o log.
 */
export async function postEmail(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  options: HttpSenderOptions,
): Promise<void> {
  const send = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await send(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? EMAIL_TIMEOUT_MS),
    });
  } catch {
    throw new EmailSendError(null);
  }
  // Libera a conexão sem ler o corpo.
  await response.body?.cancel().catch(() => undefined);
  if (!response.ok) throw new EmailSendError(response.status);
}
