import request from 'supertest';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { seedProfessional } from '../../support/factories';
import { makePublicBookingBody } from '../../support/public-booking';

// Byte nulo e surrogate UTF-16 solto passam pelo JSON.parse e o banco os recusa (seria 500).
describe('Texto que o banco não grava (e2e)', () => {
  let ctx: TestApp;
  let ips = 0;

  const startAt = clinicInstant('2026-11-09 10:00').toISOString();
  const BAD: [string, string][] = [
    ['byte nulo', 'marcador\u0000x'],
    ['surrogate alto solto', 'marcador\ud800x'],
    ['surrogate baixo solto', 'marcador\udc00x'],
  ];

  beforeAll(async () => {
    ctx = await createTestApp();
    await truncateAll(ctx.prisma);
    await seedProfessional(ctx.prisma);
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  // IP próprio a cada envio: o rate limit das rotas não pode contaminar os casos.
  const post = (url: string, payload: object) => {
    ips += 1;
    return request(ctx.app.getHttpServer())
      .post(url)
      .set('X-Forwarded-For', `198.19.0.${ips}`)
      .send(payload);
  };

  const expectRejected = (res: request.Response, fields: string[]): void => {
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { fields },
    });
    expect(res.text).not.toContain('marcador');
  };

  describe.each(BAD)('%s', (_label, bad) => {
    it.each(['name', 'notes', 'idempotencyKey', 'captchaToken'])(
      'pedido público com o texto em %s → 400, sem gravar',
      async (field) => {
        const res = await post('/public/appointments', {
          ...makePublicBookingBody({ startAt }),
          [field]: bad,
        });
        expectRejected(res, [field]);
        expect(await ctx.prisma.appointment.count()).toBe(0);
        expect(await ctx.prisma.patient.count()).toBe(0);
      },
    );

    it('login (outra rota) → 400', async () => {
      const res = await post('/auth/login', {
        email: 'dentista@example.com',
        password: bad,
      });
      expectRejected(res, ['password']);
    });

    it('texto aninhado → 400 com o nome do campo', async () => {
      const res = await post('/auth/login', { email: { a: ['ok', bad] } });
      expectRejected(res, ['email']);
    });
  });

  it('corpo muito aninhado não estoura a pilha', async () => {
    const depth = 20_000;
    const res = await request(ctx.app.getHttpServer())
      .post('/auth/login')
      .set('X-Forwarded-For', '198.19.1.1')
      .set('Content-Type', 'application/json')
      .send(`{"x":${'['.repeat(depth)}"\\ud800"${']'.repeat(depth)}}`);
    expect(res.status).toBe(400);
  });

  it('par de surrogates (emoji) continua aceito', async () => {
    const res = await post(
      '/public/appointments',
      makePublicBookingBody({ startAt, name: 'Maria 😀', notes: 'oi 😀' }),
    );
    expect(res.status).toBe(201);
  });
});
