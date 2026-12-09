import { TurnstileVerifier } from './turnstile-verifier';

const SECRET = 'segredo-marcador-A1';
const TOKEN = 'token-marcador-B2';
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

type FetchArgs = Parameters<typeof fetch>;

/** Corpo enviado, em qualquer das formas aceitas pelo siteverify. */
async function sentFields(args: FetchArgs): Promise<Record<string, string>> {
  const req = new Request(...args);
  const type = req.headers.get('content-type') ?? '';
  if (type.includes('application/json')) {
    return (await req.json()) as Record<string, string>;
  }
  const form = await req.formData();
  const fields: Record<string, string> = {};
  form.forEach((value, key) => {
    fields[key] = typeof value === 'string' ? value : value.name;
  });
  return fields;
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('[RN-17] TurnstileVerifier (spec 10.2): nenhum teste chama a Cloudflare', () => {
  let fetchSpy: jest.SpyInstance<ReturnType<typeof fetch>, FetchArgs>;
  let written: string[];
  const restores: (() => void)[] = [];
  const verifier = () => new TurnstileVerifier(SECRET);

  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
    written = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      const spy = jest
        .spyOn(console, method)
        .mockImplementation((...args: unknown[]) => {
          written.push(args.map(String).join(' '));
        });
      restores.push(() => spy.mockRestore());
    }
    for (const stream of [process.stdout, process.stderr]) {
      const spy = jest
        .spyOn(stream, 'write')
        .mockImplementation((chunk: unknown) => {
          written.push(String(chunk));
          return true;
        });
      restores.push(() => spy.mockRestore());
    }
  });

  afterEach(() => {
    restores.splice(0).forEach((r) => r());
    fetchSpy.mockRestore();
  });

  const noSecrets = () => {
    const log = written.join('');
    expect(log.includes(TOKEN)).toBe(false);
    expect(log.includes(SECRET)).toBe(false);
  };

  it('[CA-3.23] success:true → true, com POST de secret e response ao siteverify', async () => {
    fetchSpy.mockImplementation(() => Promise.resolve(json({ success: true })));
    await expect(verifier().verify(TOKEN)).resolves.toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [input, init] = fetchSpy.mock.calls[0];
    const url = input instanceof Request ? input.url : String(input);
    expect(url).toBe(SITEVERIFY);
    expect(init?.method).toBe('POST');
    expect(await sentFields([input, init])).toMatchObject({
      secret: SECRET,
      response: TOKEN,
    });
    noSecrets();
  });

  const refusals: [string, () => Promise<Response>][] = [
    ['success:false', () => Promise.resolve(json({ success: false }))],
    [
      'rede fora do ar',
      () => Promise.reject(new TypeError(`fetch failed ${TOKEN} ${SECRET}`)),
    ],
    ['HTTP 500', () => Promise.resolve(new Response('x', { status: 500 }))],
    [
      'HTTP 500 com success:true',
      () => Promise.resolve(json({ success: true }, 500)),
    ],
    [
      'HTML no lugar de JSON',
      () => Promise.resolve(new Response('<html></html>', { status: 200 })),
    ],
    ['corpo vazio', () => Promise.resolve(new Response('', { status: 200 }))],
    ['JSON null', () => Promise.resolve(json(null))],
    ['JSON sem success', () => Promise.resolve(json({}))],
    ['success como texto', () => Promise.resolve(json({ success: 'true' }))],
    ['success como 1', () => Promise.resolve(json({ success: 1 }))],
  ];

  it.each(refusals)(
    '[CA-3.23] %s → false, sem rejeitar e sem logar token nem segredo',
    async (_label, answer) => {
      fetchSpy.mockImplementation(answer);
      await expect(verifier().verify(TOKEN)).resolves.toBe(false);
      noSecrets();
    },
  );

  // Relógio real: o limite de 5 s é do provedor, não uma regra de calendário.
  const timed = async () => {
    const started = process.hrtime.bigint();
    const result = await verifier().verify(TOKEN);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    return { result, ms };
  };

  it('[CA-3.23] provedor que não responde → false em ~5 s', async () => {
    fetchSpy.mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener('abort', () =>
            reject(signal.reason as Error),
          );
        }),
    );
    const { result, ms } = await timed();
    expect(result).toBe(false);
    expect(ms).toBeGreaterThanOrEqual(4900);
    expect(ms).toBeLessThan(6500);
    noSecrets();
  }, 8000);

  it('[CA-3.23] cabeçalhos chegam mas o corpo trava → false em ~5 s', async () => {
    fetchSpy.mockImplementation((_input, init) => {
      const signal = init?.signal;
      const stream = new ReadableStream({
        start(controller) {
          signal?.addEventListener('abort', () =>
            controller.error(signal.reason),
          );
        },
      });
      return Promise.resolve(new Response(stream, { status: 200 }));
    });
    const { result, ms } = await timed();
    expect(result).toBe(false);
    expect(ms).toBeGreaterThanOrEqual(4900);
    expect(ms).toBeLessThan(6500);
    noSecrets();
  }, 8000);
});
