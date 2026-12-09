import { loadEmailConfig } from './email-config';

const API_KEY = 're_CHAVE_SECRETA_123';

const COMMON = {
  MAIL_FROM: 'Consultório <nao-responda@envio.draeloisapaiva.com.br>',
  MAIL_REPLY_TO: 'contato@draeloisapaiva.com.br',
  DENTIST_NOTIFICATION_EMAIL: 'dentista@draeloisapaiva.com.br',
  WEB_BASE_URL: 'https://agenda.draeloisapaiva.com.br',
  CLINIC_NAME: 'Consultório Dra. Eloísa',
  CLINIC_PHONE: '(31) 3333-4444',
  CLINIC_ADDRESS: 'Rua das Flores, 100, Belo Horizonte',
};

const PRODUCTION: NodeJS.ProcessEnv = {
  ...COMMON,
  NODE_ENV: 'production',
  EMAIL_SENDER: 'provider',
  EMAIL_PROVIDER_API_KEY: API_KEY,
};

const parsed = {
  from: COMMON.MAIL_FROM,
  replyTo: COMMON.MAIL_REPLY_TO,
  dentistEmail: COMMON.DENTIST_NOTIFICATION_EMAIL,
  webBaseUrl: COMMON.WEB_BASE_URL,
  clinic: {
    name: COMMON.CLINIC_NAME,
    phone: COMMON.CLINIC_PHONE,
    address: COMMON.CLINIC_ADDRESS,
  },
};

function messageOfFailure(env: NodeJS.ProcessEnv): string {
  try {
    loadEmailConfig(env);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('loadEmailConfig deveria ter lançado');
}

describe('loadEmailConfig', () => {
  it('produção completa → provider com a chave e os dados da clínica', () => {
    expect(loadEmailConfig(PRODUCTION)).toEqual({
      ...parsed,
      sender: 'provider',
      apiKey: API_KEY,
    });
  });

  it('fake (.env.test)', () => {
    expect(
      loadEmailConfig({ ...COMMON, NODE_ENV: 'test', EMAIL_SENDER: 'fake' }),
    ).toEqual({ ...parsed, sender: 'fake' });
  });

  it('mailpit com MAILPIT_URL', () => {
    expect(
      loadEmailConfig({
        ...COMMON,
        EMAIL_SENDER: 'mailpit',
        MAILPIT_URL: 'http://mailpit:8025',
      }),
    ).toEqual({
      ...parsed,
      sender: 'mailpit',
      mailpitUrl: 'http://mailpit:8025',
    });
  });

  it('ambiente de dev vazio → mailpit local e valores de exemplo', () => {
    const config = loadEmailConfig({});

    expect(config).toMatchObject({
      sender: 'mailpit',
      mailpitUrl: 'http://localhost:8025',
      webBaseUrl: 'http://localhost:3000',
    });
    for (const address of [config.from, config.replyTo, config.dentistEmail]) {
      expect(address).toContain('@');
    }
    expect(config.clinic.name.trim()).not.toBe('');
    expect(config.clinic.address.trim()).not.toBe('');
  });

  it.each([
    'https://agenda.draeloisapaiva.com.br/',
    'https://agenda.draeloisapaiva.com.br//',
  ])('webBaseUrl sem barra final (%s)', (url) => {
    expect(
      loadEmailConfig({ ...PRODUCTION, WEB_BASE_URL: url }).webBaseUrl,
    ).toBe('https://agenda.draeloisapaiva.com.br');
  });

  it.each([undefined, '', 'mailpit', 'fake', 'smtp'])(
    'produção com EMAIL_SENDER=%s lança citando a variável, sem a chave',
    (value) => {
      const message = messageOfFailure({ ...PRODUCTION, EMAIL_SENDER: value });

      expect(message).toContain('EMAIL_SENDER');
      expect(message).not.toContain(API_KEY);
    },
  );

  it.each([undefined, '', '   '])(
    'produção com EMAIL_PROVIDER_API_KEY=%j lança citando a variável',
    (value) => {
      expect(
        messageOfFailure({ ...PRODUCTION, EMAIL_PROVIDER_API_KEY: value }),
      ).toContain('EMAIL_PROVIDER_API_KEY');
    },
  );

  it('segredo colado na variável errada não aparece na mensagem', () => {
    const message = messageOfFailure({ ...PRODUCTION, EMAIL_SENDER: API_KEY });

    expect(message).toContain('EMAIL_SENDER');
    expect(message).not.toContain(API_KEY);
  });

  const REQUIRED = [
    'MAIL_FROM',
    'MAIL_REPLY_TO',
    'DENTIST_NOTIFICATION_EMAIL',
    'WEB_BASE_URL',
    'CLINIC_NAME',
    'CLINIC_ADDRESS',
  ];

  it.each(
    REQUIRED.flatMap((name) =>
      [undefined, '', '   '].map((value) => [name, value] as const),
    ),
  )('produção com %s=%j lança citando a variável', (name, value) => {
    const message = messageOfFailure({ ...PRODUCTION, [name]: value });

    expect(message).toContain(name);
    expect(message).not.toContain(API_KEY);
  });

  it.each([
    ['MAIL_FROM', 'nao-responda@example.com'],
    ['MAIL_FROM', 'Consultório <nao-responda@EXAMPLE.com>'],
    ['MAIL_REPLY_TO', 'contato@example.com'],
    ['DENTIST_NOTIFICATION_EMAIL', 'dentista@example.com'],
    ['WEB_BASE_URL', 'http://localhost:3000'],
    ['WEB_BASE_URL', 'https://LOCALHOST'],
    ['WEB_BASE_URL', 'http://127.0.0.1:3000/'],
  ])(
    'produção com valor de exemplo em %s (%s) lança sem repetir o valor',
    (name, value) => {
      const message = messageOfFailure({ ...PRODUCTION, [name]: value });

      expect(message).toContain(name);
      expect(message).not.toContain(value);
    },
  );
});
