import {
  postEmail,
  type EmailMessage,
  type EmailSender,
  type HttpSenderOptions,
} from './email-sender';

export interface MailpitSenderConfig {
  /** `MAILPIT_URL`, sem o caminho da API. */
  baseUrl: string;
  /** `MAIL_FROM`: `endereco@dominio` ou `Nome <endereco@dominio>`. */
  from: string;
}

/** O Mailpit quer nome e endereço separados. */
function parseAddress(value: string): { Email: string; Name?: string } {
  const named = /^(.*)<([^<>]+)>\s*$/.exec(value);
  if (!named) return { Email: value.trim() };
  const name = named[1].trim().replace(/^"(.*)"$/, '$1');
  const email = named[2].trim();
  return name ? { Email: email, Name: name } : { Email: email };
}

/** Desenvolvimento: `POST {baseUrl}/api/v1/send`. */
export class MailpitEmailSender implements EmailSender {
  constructor(
    private readonly config: MailpitSenderConfig,
    private readonly options: HttpSenderOptions = {},
  ) {}

  send(message: EmailMessage): Promise<void> {
    return postEmail(
      `${this.config.baseUrl.replace(/\/+$/, '')}/api/v1/send`,
      {},
      {
        From: parseAddress(this.config.from),
        To: [{ Email: message.to }],
        ReplyTo: [{ Email: message.replyTo }],
        Subject: message.subject,
        Text: message.text,
        HTML: message.html,
      },
      this.options,
    );
  }
}
