import {
  expectNoLeak,
  failureOf,
  fakeFetch,
  FROM,
  FROM_ADDRESS,
  FROM_NAME,
  jsonBody,
  MESSAGE,
  neverResponds,
} from '../../../test/support/email-http';
import { MailpitEmailSender } from './mailpit.email-sender';

const BASE_URL = 'http://localhost:8025';

function sender(
  fetch: typeof globalThis.fetch,
  { from = FROM, timeoutMs }: { from?: string; timeoutMs?: number } = {},
) {
  return new MailpitEmailSender(
    { baseUrl: BASE_URL, from },
    { fetch, timeoutMs },
  );
}

describe('[RN-64] adaptador mailpit (POST /api/v1/send)', () => {
  // CA-4.15: Dado todos os e-mails, então cada um tem versão texto puro, remetente do
  // domínio da clínica, `Reply-To` para o e-mail real da clínica e horários escritos no
  // fuso da clínica.
  it('[CA-4.15] corpo com From, ReplyTo, Text e HTML no formato do Mailpit', async () => {
    const { fetch, calls } = fakeFetch();

    await sender(fetch).send(MESSAGE);

    expect(calls).toHaveLength(1);
    const body = jsonBody(calls[0]);
    expect(body.From).toEqual({ Email: FROM_ADDRESS, Name: FROM_NAME });
    expect(body.To).toEqual([{ Email: MESSAGE.to }]);
    expect(body.ReplyTo).toEqual([{ Email: MESSAGE.replyTo }]);
    expect(body.Subject).toBe(MESSAGE.subject);
    expect(body.Text).toBe(MESSAGE.text);
    expect(body.HTML).toBe(MESSAGE.html);
  });

  it('[CA-4.15] MAIL_FROM sem nome vira só From.Email', async () => {
    const { fetch, calls } = fakeFetch();

    await sender(fetch, { from: FROM_ADDRESS }).send(MESSAGE);

    expect(jsonBody(calls[0]).From).toEqual({ Email: FROM_ADDRESS });
  });

  it('POST {url}/api/v1/send em JSON, com AbortSignal', async () => {
    const { fetch, calls } = fakeFetch();

    await sender(fetch).send(MESSAGE);

    expect(calls[0].url).toBe(`${BASE_URL}/api/v1/send`);
    expect(calls[0].init.method).toBe('POST');
    expect(new Headers(calls[0].init.headers).get('content-type')).toContain(
      'application/json',
    );
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([400, 404, 500])(
    'status %i → EmailSendError com o status e sem dado sensível',
    async (status) => {
      const { fetch } = fakeFetch(() =>
        Promise.resolve(
          new Response(`RESPOSTA-DO-PROVEDOR ${MESSAGE.to}`, { status }),
        ),
      );

      const error = await failureOf(sender(fetch).send(MESSAGE));

      expect(error.status).toBe(status);
      expectNoLeak(error);
    },
  );

  it('erro de rede → EmailSendError(null), sem repassar a mensagem original', async () => {
    const { fetch } = fakeFetch(() =>
      Promise.reject(new TypeError(`RESPOSTA-DO-PROVEDOR ${MESSAGE.to}`)),
    );

    const error = await failureOf(sender(fetch).send(MESSAGE));

    expect(error.status).toBeNull();
    expectNoLeak(error);
  });

  it('sem resposta no prazo → aborta e dá EmailSendError(null)', async () => {
    const { fetch, calls } = fakeFetch(neverResponds);

    const error = await failureOf(
      sender(fetch, { timeoutMs: 20 }).send(MESSAGE),
    );

    expect(calls[0].init.signal!.aborted).toBe(true);
    expect(error.status).toBeNull();
    expectNoLeak(error);
  }, 2_000);
});
