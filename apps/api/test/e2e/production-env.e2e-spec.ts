import type { NestExpressApplication } from '@nestjs/platform-express';

const KEYS = [
  'NODE_ENV',
  'TURNSTILE_SECRET_KEY',
  'CLINIC_PHONE',
  'EMAIL_SENDER',
  'EMAIL_PROVIDER_API_KEY',
  'MAIL_FROM',
  'MAIL_REPLY_TO',
  'DENTIST_NOTIFICATION_EMAIL',
  'WEB_BASE_URL',
  'CLINIC_NAME',
  'CLINIC_ADDRESS',
  'SCHEDULER_ENABLED',
] as const;

/**
 * Sobe a app como em produção, sem trocar provider nenhum. Módulos recarregados porque a
 * checagem pode ler o ambiente na carga.
 */
async function boot(env: Record<string, string | undefined>): Promise<void> {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await jest.isolateModulesAsync(async () => {
    const { Test } =
      jest.requireActual<typeof import('@nestjs/testing')>('@nestjs/testing');
    const { AppModule } = jest.requireActual<
      typeof import('../../src/app.module')
    >('../../src/app.module');
    const { configureApp } = jest.requireActual<
      typeof import('../../src/common/configure-app')
    >('../../src/common/configure-app');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
    await app.close();
  });
}

// Ruling do orquestrador (briefing da tarefa 3): em produção, sem TURNSTILE_SECRET_KEY ou
// CLINIC_PHONE o boot cai (fail-closed; a frase da RN-18 ficaria sem telefone).
describe('Boot em produção (e2e)', () => {
  const original = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const production = {
    NODE_ENV: 'production',
    TURNSTILE_SECRET_KEY: 'fake-production-turnstile-secret',
    CLINIC_PHONE: '(31) 3000-0000',
    EMAIL_SENDER: 'provider',
    EMAIL_PROVIDER_API_KEY: 'fake-production-email-key',
    MAIL_FROM: 'Consultório <nao-responda@envio.draeloisapaiva.com.br>',
    MAIL_REPLY_TO: 'contato@draeloisapaiva.com.br',
    DENTIST_NOTIFICATION_EMAIL: 'dentista@draeloisapaiva.com.br',
    WEB_BASE_URL: 'https://agenda.draeloisapaiva.com.br',
    CLINIC_NAME: 'Consultório Dra. Eloísa',
    CLINIC_ADDRESS: 'Rua das Flores, 100, Belo Horizonte',
    // O .env.test desliga o agendador; em produção isso é recusado.
    SCHEDULER_ENABLED: 'true',
  };

  // Chaves secretas de teste documentadas pela Cloudflare: passa sempre, falha sempre e
  // "token já gasto". Com a primeira em produção o captcha deixa de existir em silêncio.
  const CLOUDFLARE_TEST_SECRETS = [
    ['passa sempre', '1x0000000000000000000000000000000AA'],
    ['falha sempre', '2x0000000000000000000000000000000AA'],
    ['token já gasto', '3x0000000000000000000000000000000AA'],
  ];

  afterEach(() => {
    for (const key of KEYS) {
      const value = original[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe('[RN-18] configuração obrigatória em produção', () => {
    it('com a configuração completa a app sobe', async () => {
      await expect(boot(production)).resolves.toBeUndefined();
    });

    it.each([
      ['TURNSTILE_SECRET_KEY', 'ausente', undefined],
      ['TURNSTILE_SECRET_KEY', 'vazia', ''],
      ['CLINIC_PHONE', 'ausente', undefined],
      ['CLINIC_PHONE', 'vazia', ''],
      ['CLINIC_PHONE', 'só com espaços', '   '],
      ['EMAIL_SENDER', 'ausente', undefined],
      ['EMAIL_SENDER', 'fake', 'fake'],
      ['EMAIL_SENDER', 'mailpit', 'mailpit'],
      ['EMAIL_PROVIDER_API_KEY', 'ausente', undefined],
      ['EMAIL_PROVIDER_API_KEY', 'vazia', ''],
      ['MAIL_FROM', 'ausente', undefined],
      ['MAIL_FROM', 'de exemplo', 'nao-responda@example.com'],
      ['MAIL_REPLY_TO', 'ausente', undefined],
      ['DENTIST_NOTIFICATION_EMAIL', 'ausente', undefined],
      ['WEB_BASE_URL', 'ausente', undefined],
      ['WEB_BASE_URL', 'local', 'http://localhost:3000'],
      ['CLINIC_NAME', 'ausente', undefined],
      ['CLINIC_ADDRESS', 'só com espaços', '   '],
      // Sem jobs não há prazo de aprovação nem o expurgo da RN-70.
      ['SCHEDULER_ENABLED', 'false', 'false'],
    ])(
      '%s %s → o boot falha citando a variável',
      async (key, _label, value) => {
        await expect(boot({ ...production, [key]: value })).rejects.toThrow(
          key,
        );
      },
    );

    it('[RN-70] sem SCHEDULER_ENABLED o agendador fica ligado e a app sobe', async () => {
      await expect(
        boot({ ...production, SCHEDULER_ENABLED: undefined }),
      ).resolves.toBeUndefined();
    });

    it.each(CLOUDFLARE_TEST_SECRETS)(
      'chave de teste da Cloudflare (%s) → o boot falha citando a variável, sem o valor',
      async (_label, secret) => {
        expect(secret).toHaveLength(35);
        const failure: unknown = await boot({
          ...production,
          TURNSTILE_SECRET_KEY: secret,
        }).then(
          () => null,
          (error: unknown) => error,
        );
        expect(failure).not.toBeNull();
        const { message } = failure as Error;
        expect(message).toContain('TURNSTILE_SECRET_KEY');
        expect(message).not.toContain(secret);
      },
    );

    it('fora de produção a falta de CLINIC_PHONE não derruba o boot', async () => {
      await expect(
        boot({ NODE_ENV: 'test', CLINIC_PHONE: undefined }),
      ).resolves.toBeUndefined();
    });
  });
});
