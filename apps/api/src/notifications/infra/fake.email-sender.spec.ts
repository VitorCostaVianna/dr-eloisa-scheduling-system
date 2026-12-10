import {
  EmailSendError,
  type EmailMessage,
  type EmailSender,
} from './email-sender';
import { FakeEmailSender } from './fake.email-sender';

const message = (idempotencyKey: string): EmailMessage => ({
  to: 'maria@example.com',
  subject: 'Sua consulta foi confirmada',
  text: 'texto',
  html: '<p>texto</p>',
  replyTo: 'contato@example.com',
  idempotencyKey,
});

describe('[RN-60] porta EmailSender com adaptador falso', () => {
  // CA-4.20: Dado o adaptador de e-mail trocado por um falso em teste, então todo o fluxo
  // (outbox, retentativa, lembrete) funciona sem tocar no código de domínio (porta
  // `EmailSender`).
  it('[CA-4.20] guarda em sent[] a mensagem inteira, na ordem', async () => {
    const fake = new FakeEmailSender();
    const port: EmailSender = fake;

    await port.send(message('a'));
    await port.send(message('b'));

    expect(fake.sent).toEqual([message('a'), message('b')]);
  });

  it('[CA-4.20] failNext(2): dois envios falham fora de sent[], o terceiro passa', async () => {
    const fake = new FakeEmailSender();
    fake.failNext(2);

    await expect(fake.send(message('a'))).rejects.toBeInstanceOf(
      EmailSendError,
    );
    await expect(fake.send(message('b'))).rejects.toBeInstanceOf(
      EmailSendError,
    );
    expect(fake.sent).toEqual([]);

    await fake.send(message('c'));
    expect(fake.sent).toEqual([message('c')]);
  });

  it('[CA-4.20] cada instância começa vazia e sem falha programada', async () => {
    const first = new FakeEmailSender();
    first.failNext(1);
    const second = new FakeEmailSender();

    await second.send(message('a'));

    expect(second.sent).toHaveLength(1);
    expect(first.sent).toEqual([]);
  });
});
