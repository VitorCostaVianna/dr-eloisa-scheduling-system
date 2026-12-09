// Apoio dos testes dos adaptadores HTTP: fetch falso e verificação de vazamento.
import { inspect } from 'node:util';
import {
  EmailSendError,
  type EmailMessage,
} from '../../src/notifications/infra/email-sender';

export const MESSAGE: EmailMessage = {
  to: 'maria.souza@paciente.example',
  subject: 'Sua consulta foi confirmada',
  text: 'Olá, Maria! CORPO-TEXTO-SIGILOSO',
  html: '<p>Olá, Maria! CORPO-HTML-SIGILOSO</p>',
  replyTo: 'contato@draeloisapaiva.com.br',
  idempotencyKey: 'confirmed:evt-123',
};

export const FROM_ADDRESS = 'nao-responda@envio.draeloisapaiva.com.br';
export const FROM_NAME = 'Consultório Dra. Eloísa';
export const FROM = `${FROM_NAME} <${FROM_ADDRESS}>`;

export interface Call {
  url: string;
  init: RequestInit;
}

/** fetch falso que registra as chamadas e responde com `respond`. */
export function fakeFetch(
  respond: (init: RequestInit) => Promise<Response> = () =>
    Promise.resolve(new Response('{"id":"x","ID":"x"}', { status: 200 })),
): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = (input: unknown, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return respond(init);
  };
  return { fetch: impl, calls };
}

/** Provedor mudo: só termina quando o `signal` aborta. */
export function neverResponds(init: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init.signal!;
    // Segura o event loop (o timer do AbortSignal.timeout não segura).
    const keepAlive = setTimeout(() => reject(new Error('sem abort')), 4_000);
    signal.addEventListener('abort', () => {
      clearTimeout(keepAlive);
      reject(signal.reason as Error);
    });
  });
}

export const jsonBody = (call: Call) =>
  JSON.parse(call.init.body as string) as Record<string, unknown>;

export async function failureOf(
  promise: Promise<void>,
): Promise<EmailSendError> {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(EmailSendError);
  return error as EmailSendError;
}

/** Nada sensível no erro, nem em `cause` ou outra propriedade que iria para o log. */
export function expectNoLeak(error: Error, extra: string[] = []): void {
  const dump = `${error.message}\n${inspect(error, { depth: 10 })}\n${JSON.stringify(error)}`;
  for (const secret of [
    MESSAGE.to,
    MESSAGE.replyTo,
    FROM_ADDRESS,
    'CORPO-TEXTO-SIGILOSO',
    'CORPO-HTML-SIGILOSO',
    'RESPOSTA-DO-PROVEDOR',
    ...extra,
  ]) {
    expect(dump).not.toContain(secret);
  }
}
