import request from 'supertest';
import { TurnstileVerifier } from '../../../src/scheduling/infra/captcha/turnstile-verifier';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { seedProfessional } from '../../support/factories';
import { makePublicBookingBody } from '../../support/public-booking';

// Foco da revisão 1: o verificador de produção na app, com o `fetch` global falso (nenhum
// teste chama a Cloudflare; o supertest não usa `fetch`).
describe('Pedido público com o provedor de captcha falhando (e2e)', () => {
  let ctx: TestApp;
  let fetchSpy: jest.SpyInstance | undefined;
  let ips = 0;

  beforeAll(async () => {
    ctx = await createTestApp({
      captcha: new TurnstileVerifier('segredo-de-teste'),
    });
    await truncateAll(ctx.prisma);
    await seedProfessional(ctx.prisma);
  });

  afterEach(() => fetchSpy?.mockRestore());

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  const send = () =>
    request(ctx.app.getHttpServer())
      .post('/public/appointments')
      .set('X-Forwarded-For', `198.19.0.${++ips}`)
      .send(
        makePublicBookingBody({
          startAt: clinicInstant('2026-11-09 10:00').toISOString(),
          captchaToken: 'token-qualquer',
        }),
      );

  const failures: [string, () => Promise<Response>][] = [
    ['fora do ar', () => Promise.reject(new TypeError('fetch failed'))],
    [
      'respondendo 500',
      () => Promise.resolve(new Response('erro', { status: 500 })),
    ],
    [
      'respondendo lixo',
      () => Promise.resolve(new Response('<html>oi</html>', { status: 200 })),
    ],
  ];

  describe('[RN-17] falha do provedor nunca aceita o pedido', () => {
    it.each(failures)(
      '[CA-3.23] provedor %s → 422 CAPTCHA_FAILED, nada criado',
      async (_label, answer) => {
        fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(answer);
        const res = await send();
        expect(res.status).toBe(422);
        expect(res.body.code).toBe('CAPTCHA_FAILED');
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(await ctx.prisma.appointment.count()).toBe(0);
        expect(await ctx.prisma.patient.count()).toBe(0);
      },
    );
  });
});
