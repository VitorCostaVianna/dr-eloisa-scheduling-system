import request from 'supertest';
import { createTestApp, type TestApp } from '../../support/app';
import { truncateAll } from '../../support/db';
import { seedProfessional } from '../../support/factories';

// m1 da revisão final: corpo muito aninhado, sem texto inválido, estourava a pilha no
// class-transformer e virava 500.
describe('Corpo JSON aninhado demais (e2e)', () => {
  let ctx: TestApp;
  let ips = 0;

  const arrays = (depth: number, key = 'x') =>
    `{"${key}":${'['.repeat(depth)}"ok"${']'.repeat(depth)}}`;
  // 10 000 e não 20 000: o corpo precisa caber no limite de 100 kB do parser.
  const objects = (depth: number) =>
    `${'{"a":'.repeat(depth)}1${'}'.repeat(depth)}`;

  beforeAll(async () => {
    ctx = await createTestApp();
    await truncateAll(ctx.prisma);
    await seedProfessional(ctx.prisma);
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  it.each<[string, string, string]>([
    ['login, 20 000 arrays', '/auth/login', arrays(20_000)],
    ['login, 10 000 objetos', '/auth/login', objects(10_000)],
    ['pedido público', '/public/appointments', arrays(20_000, 'name')],
    // DTO que aceita texto não gravável: o limite de profundidade vale mesmo assim.
    [
      'cancelamento pelo link',
      '/public/cancellation/lookup',
      arrays(20_000, 'token'),
    ],
  ])('%s → 400 VALIDATION_FAILED, não 500', async (_label, url, body) => {
    const res = await request(ctx.app.getHttpServer())
      .post(url)
      .set('X-Forwarded-For', `198.19.2.${++ips}`)
      .set('Content-Type', 'application/json')
      .send(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(await ctx.prisma.appointment.count()).toBe(0);
  });
});
