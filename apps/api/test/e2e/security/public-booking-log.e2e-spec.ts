import { EventEmitter2 } from '@nestjs/event-emitter';
import { Logger, PinoLogger } from 'nestjs-pino';
import { symbols } from 'pino';
import request from 'supertest';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import type { CaptchaVerifier } from '../../../src/scheduling/infra/captcha/captcha-verifier';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { seedProfessional } from '../../support/factories';
import { makePublicBookingBody } from '../../support/public-booking';

const CAPTCHA = 'captcha-marcador-Qx81';
const verifier: CaptchaVerifier = {
  verify: (token) => Promise.resolve(token === CAPTCHA),
};

// Padrão de http-log-secrets: captura o destino do pino (HTTP e Logger do Nest) e o
// console. As asserções comparam rótulos, nunca valores.
describe('Dados do pedido público fora do log (e2e)', () => {
  let ctx: TestApp;
  const written: string[] = [];
  const restores: (() => void)[] = [];

  beforeAll(async () => {
    ctx = await createTestApp({ captcha: verifier });
    ctx.app.useLogger(ctx.app.get(Logger));
    await truncateAll(ctx.prisma);
    await seedProfessional(ctx.prisma);
    const root = PinoLogger.root as unknown as Record<
      symbol,
      { write: (line: string) => boolean }
    >;
    const pino = jest
      .spyOn(root[symbols.streamSym], 'write')
      .mockImplementation((line: string) => {
        written.push(line);
        return true;
      });
    restores.push(() => pino.mockRestore());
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

  afterAll(async () => {
    restores.forEach((r) => r());
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  describe('[RN-17] nenhum dado pessoal nem token no log', () => {
    it('sucesso, repetição, recusas, honeypot, 400 e listener com falha: nada pessoal no log', async () => {
      const server = ctx.app.getHttpServer();
      let ip = 0;
      const send = (body: object) =>
        request(server)
          .post('/public/appointments')
          .set('X-Forwarded-For', `198.19.1.${++ip}`)
          .send(body);
      const payload = (local: string, patch: object = {}) => ({
        ...makePublicBookingBody({
          startAt: clinicInstant(local).toISOString(),
          name: 'Zuleica Marcador',
          phone: '(31) 97777-1234',
          email: 'zuleica.marcador@example.com',
          notes: 'observacao-marcador-Kp3',
          captchaToken: CAPTCHA,
        }),
        ...patch,
      });
      const emitter = ctx.app.get(EventEmitter2);
      const listener = (): void => {
        throw new Error('falha zuleica.marcador@example.com');
      };
      emitter.on(AppointmentEvents.Requested, listener);

      const first = payload('2026-11-09 08:00');
      const ok = await send(first);
      emitter.off(AppointmentEvents.Requested, listener);
      expect(ok.status).toBe(201);
      expect((await send(first)).status).toBe(201);
      expect((await send(payload('2026-11-09 08:00'))).status).toBe(409);
      expect((await send(payload('2026-11-09 09:00'))).status).toBe(201);
      expect((await send(payload('2026-11-09 10:00'))).status).toBe(422);
      const refused = await send(
        payload('2026-11-09 10:00', { captchaToken: `${CAPTCHA}-ruim` }),
      );
      expect(refused.status).toBe(422);
      const honey = await send(
        payload('2026-11-09 10:00', { website: 'honeypot-marcador-Zz9' }),
      );
      expect(honey.status).toBe(201);
      const invalid = await send(payload('2026-11-09 10:00', { extra: 1 }));
      expect(invalid.status).toBe(400);

      // A linha da resposta sai no 'finish', que pode vir depois do supertest resolver.
      await new Promise((r) => setTimeout(r, 200));
      const log = written.join('');
      expect(log.includes('/public/appointments')).toBe(true);
      const secrets: Record<string, string> = {
        nome: 'Zuleica',
        telefone: '97777-1234',
        'telefone sem máscara': '977771234',
        'e-mail': 'zuleica.marcador',
        observação: 'observacao-marcador',
        'token de cancelamento': ok.body.cancellationToken,
        'token falso do honeypot': honey.body.cancellationToken,
        captchaToken: CAPTCHA,
        website: 'honeypot-marcador',
      };
      const leaked = (haystack: string) =>
        Object.entries(secrets)
          .filter(([, v]) => haystack.includes(v))
          .map(([label]) => label);
      expect(leaked(log)).toEqual([]);
      const events = await ctx.prisma.appointmentEvent.findMany();
      expect(events).toHaveLength(2);
      // `seq` é BigInt (ADR 038): sem o replacer o JSON.stringify lança.
      const dump = JSON.stringify(events, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      );
      expect(leaked(dump)).toEqual([]);
    });
  });
});
