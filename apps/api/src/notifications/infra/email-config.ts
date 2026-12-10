interface CommonEmailConfig {
  /** `MAIL_FROM`. */
  from: string;
  /** `MAIL_REPLY_TO`. */
  replyTo: string;
  /** `DENTIST_NOTIFICATION_EMAIL`. */
  dentistEmail: string;
  /** `WEB_BASE_URL`, sem barra no final. */
  webBaseUrl: string;
  /** `CLINIC_NAME`, `CLINIC_PHONE`, `CLINIC_ADDRESS`. */
  clinic: { name: string; phone: string; address: string };
}

/** Discriminada por `EMAIL_SENDER`. */
export type EmailConfig = CommonEmailConfig &
  (
    | { sender: 'provider'; apiKey: string }
    | { sender: 'mailpit'; mailpitUrl: string }
    | { sender: 'fake' }
  );

export const EMAIL_CONFIG = Symbol('EMAIL_CONFIG');

// Fail-closed: com valor de exemplo o e-mail sairia (ou o link apontaria) para o nada.
const REQUIRED_IN_PRODUCTION = [
  'MAIL_FROM',
  'MAIL_REPLY_TO',
  'DENTIST_NOTIFICATION_EMAIL',
  'WEB_BASE_URL',
  'CLINIC_NAME',
  'CLINIC_ADDRESS',
];
const EXAMPLE_ADDRESS = /@example\.com(?![\w.-])/i;
const LOCAL_URL = /localhost|127\.0\.0\.1/i;

function assertRealValues(env: NodeJS.ProcessEnv): void {
  const missing = REQUIRED_IN_PRODUCTION.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`Defina em produção: ${missing.join(', ')}`);
  }
  const examples = REQUIRED_IN_PRODUCTION.filter((name) =>
    (name === 'WEB_BASE_URL' ? LOCAL_URL : EXAMPLE_ADDRESS).test(env[name]!),
  );
  if (examples.length > 0) {
    throw new Error(`Valor de exemplo em produção: ${examples.join(', ')}`);
  }
}

/**
 * Em produção (`NODE_ENV=production`), lança se `EMAIL_SENDER` não for `provider` ou se
 * faltar `EMAIL_PROVIDER_API_KEY`, remetente, destinos, `WEB_BASE_URL` ou dados da clínica
 * (valores de exemplo também são recusados). A mensagem cita a variável, nunca o valor.
 */
export function loadEmailConfig(env: NodeJS.ProcessEnv): EmailConfig {
  // Vazio ou só espaços conta como ausente.
  const read = (name: string) => env[name]?.trim() || undefined;
  const sender = read('EMAIL_SENDER');
  const apiKey = read('EMAIL_PROVIDER_API_KEY');

  if (env.NODE_ENV === 'production' && sender !== 'provider') {
    throw new Error('Defina em produção: EMAIL_SENDER=provider');
  }
  if (env.NODE_ENV === 'production') assertRealValues(env);

  const common: CommonEmailConfig = {
    from: read('MAIL_FROM') ?? 'Consultório <nao-responda@example.com>',
    replyTo: read('MAIL_REPLY_TO') ?? 'contato@example.com',
    dentistEmail: read('DENTIST_NOTIFICATION_EMAIL') ?? 'dentista@example.com',
    webBaseUrl: (read('WEB_BASE_URL') ?? 'http://localhost:3000').replace(
      /\/+$/,
      '',
    ),
    clinic: {
      name: read('CLINIC_NAME') ?? 'Consultório (exemplo)',
      phone: read('CLINIC_PHONE') ?? '(31) 3000-0000',
      address: read('CLINIC_ADDRESS') ?? 'Rua Exemplo, 100, Belo Horizonte',
    },
  };

  switch (sender ?? 'mailpit') {
    case 'provider':
      if (!apiKey) {
        throw new Error(
          'EMAIL_PROVIDER_API_KEY é obrigatória com EMAIL_SENDER=provider',
        );
      }
      return { ...common, sender: 'provider', apiKey };
    case 'mailpit':
      return {
        ...common,
        sender: 'mailpit',
        mailpitUrl: read('MAILPIT_URL') ?? 'http://localhost:8025',
      };
    case 'fake':
      return { ...common, sender: 'fake' };
    default:
      throw new Error('EMAIL_SENDER deve ser provider, mailpit ou fake');
  }
}
