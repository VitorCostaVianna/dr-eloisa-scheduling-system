import { Injectable } from '@nestjs/common';
import {
  EmailSendError,
  type EmailMessage,
  type EmailSender,
} from './email-sender';

/** Adaptador de teste: guarda o que "enviou" e falha quando mandam. */
@Injectable()
export class FakeEmailSender implements EmailSender {
  sent: EmailMessage[] = [];
  private failures = 0;

  /** Os próximos `n` envios rejeitam com `EmailSendError` e não entram em `sent`. */
  failNext(n: number): void {
    this.failures = n;
  }

  send(message: EmailMessage): Promise<void> {
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(new EmailSendError(null));
    }
    this.sent.push(message);
    return Promise.resolve();
  }
}
