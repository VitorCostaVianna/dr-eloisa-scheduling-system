import {
  postEmail,
  type EmailMessage,
  type EmailSender,
  type HttpSenderOptions,
} from './email-sender';

export interface ProviderSenderConfig {
  /** `EMAIL_PROVIDER_API_KEY`. */
  apiKey: string;
  /** `MAIL_FROM`: `endereco@dominio` ou `Nome <endereco@dominio>`. */
  from: string;
}

/**
 * Produção, no formato da API da Resend (`POST https://api.resend.com/emails`, header
 * `Idempotency-Key`). Simulado: a ADR 027 segue "Proposta".
 */
export class ProviderEmailSender implements EmailSender {
  constructor(
    private readonly config: ProviderSenderConfig,
    private readonly options: HttpSenderOptions = {},
  ) {}

  send(message: EmailMessage): Promise<void> {
    return postEmail(
      'https://api.resend.com/emails',
      {
        authorization: `Bearer ${this.config.apiKey}`,
        'idempotency-key': message.idempotencyKey,
      },
      {
        from: this.config.from,
        to: [message.to],
        reply_to: message.replyTo,
        subject: message.subject,
        text: message.text,
        html: message.html,
      },
      this.options,
    );
  }
}
