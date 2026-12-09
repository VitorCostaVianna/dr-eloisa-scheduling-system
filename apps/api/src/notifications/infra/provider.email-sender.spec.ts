import { EMAIL_TIMEOUT_MS } from './email-sender';
import {
  expectNoLeak,
  failureOf,
  fakeFetch,
  FROM,
  jsonBody,
  MESSAGE,
  neverResponds,
} from '../../../test/support/email-http';
import { ProviderEmailSender } from './provider.email-sender';

const API_KEY = 're_CHAVE_SECRETA_123';

function sender(fetch: typeof globalThis.fetch, timeoutMs?: number) {
  return new ProviderEmailSender(
    { apiKey: API_KEY, from: FROM },
    { fetch, timeoutMs },
  );
}

describe('[RN-64] adaptador provider (formato da API da Resend)', () => {
  // CA-4.15: Dado todos os e-mails, então cada um tem versão texto puro, remetente do
  // domínio da clínica, `Reply-To` para o e-mail real da clínica e horários escritos no
  // fuso da clínica.
  it('[CA-4.15] corpo com from, reply_to, texto e html', async () => {
    const { fetch, calls } = fakeFetch();

    await sender(fetch).send(MESSAGE);

    expect(calls).toHaveLength(1);
    const body = jsonBody(calls[0]);
    expect(body.from).toBe(FROM);
    expect([body.reply_to].flat()).toEqual([MESSAGE.replyTo]);
    expect([body.to].flat()).toEqual([MESSAGE.to]);
    expect(body.subject).toBe(MESSAGE.subject);
    expect(body.text).toBe(MESSAGE.text);
    expect(body.html).toBe(MESSAGE.html);
  });

  it('POST https://api.resend.com/emails com Bearer, Idempotency-Key e JSON', async () => {
    const { fetch, calls } = fakeFetch();

    await sender(fetch).send(MESSAGE);

    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect(calls[0].init.method).toBe('POST');
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${API_KEY}`);
    expect(headers.get('idempotency-key')).toBe(MESSAGE.idempotencyKey);
    expect(headers.get('content-type')).toContain('application/json');
  });

  it('manda um AbortSignal ainda não abortado, com prazo padrão de 10 s', async () => {
    const { fetch, calls } = fakeFetch();

    await sender(fetch).send(MESSAGE);

    expect(EMAIL_TIMEOUT_MS).toBe(10_000);
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0].init.signal!.aborted).toBe(false);
  });

  it.each([200, 201, 202])('status %i é sucesso', async (status) => {
    const { fetch } = fakeFetch(() =>
      Promise.resolve(new Response('{}', { status })),
    );

    await expect(sender(fetch).send(MESSAGE)).resolves.toBeUndefined();
  });

  it.each([302, 400, 401, 422, 429, 500, 503])(
    'status %i → EmailSendError com o status e sem dado sensível',
    async (status) => {
      const { fetch } = fakeFetch(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              message: `RESPOSTA-DO-PROVEDOR ${MESSAGE.to} ${API_KEY}`,
            }),
            { status },
          ),
        ),
      );

      const error = await failureOf(sender(fetch).send(MESSAGE));

      expect(error.status).toBe(status);
      expectNoLeak(error, [API_KEY]);
    },
  );

  it('erro de rede → EmailSendError(null), sem repassar a mensagem original', async () => {
    const { fetch } = fakeFetch(() =>
      Promise.reject(
        new TypeError(`RESPOSTA-DO-PROVEDOR ${MESSAGE.to} ${API_KEY}`),
      ),
    );

    const error = await failureOf(sender(fetch).send(MESSAGE));

    expect(error.status).toBeNull();
    expectNoLeak(error, [API_KEY]);
  });

  // Review Focus 3: provedor sem resposta conta como falha; o job não fica preso.
  it('sem resposta no prazo → aborta e dá EmailSendError(null)', async () => {
    const { fetch, calls } = fakeFetch(neverResponds);

    const error = await failureOf(sender(fetch, 20).send(MESSAGE));

    expect(calls[0].init.signal!.aborted).toBe(true);
    expect(error.status).toBeNull();
    expectNoLeak(error, [API_KEY]);
  }, 2_000);
});
