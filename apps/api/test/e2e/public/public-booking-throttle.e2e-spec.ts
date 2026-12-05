import request from 'supertest';
import { createTestApp, type TestApp } from '../../support/app';
import { BASE_NOW, clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { seedProfessional } from '../../support/factories';
import { makePublicBookingBody } from '../../support/public-booking';
import { ClockThrottlerStorage } from '../../support/throttler-storage';

// CA-3.24 com o rate limit contando pelo relógio falso (guia §4.3).
describe('Rate limit do pedido público (e2e)', () => {
  let ctx: TestApp;
  const clock = new FixedClock(BASE_NOW);

  beforeAll(async () => {
    ctx = await createTestApp({
      clock,
      throttlerStorage: new ClockThrottlerStorage(clock),
    });
    await truncateAll(ctx.prisma);
    await seedProfessional(ctx.prisma);
  });

  beforeEach(async () => {
    clock.current = BASE_NOW;
    await ctx.prisma.appointmentEvent.deleteMany();
    await ctx.prisma.appointment.deleteMany();
    await ctx.prisma.patient.deleteMany();
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  // Segunda 09/11: cada envio com horário e telefone próprios.
  const STARTS = [
    '2026-11-09 08:00',
    '2026-11-09 08:30',
    '2026-11-09 09:00',
    '2026-11-09 09:30',
    '2026-11-09 10:00',
    '2026-11-09 10:30',
    '2026-11-09 13:30',
    '2026-11-09 14:00',
  ];
  const send = (ip: string, i: number) =>
    request(ctx.app.getHttpServer())
      .post('/public/appointments')
      .set('X-Forwarded-For', ip)
      .send(
        makePublicBookingBody({
          startAt: clinicInstant(STARTS[i]).toISOString(),
          phone: `(31) 98888-20${String(i).padStart(2, '0')}`,
        }),
      );

  describe('[RN-17] limites por IP (spec 10.2)', () => {
    // CA-3.24: Dado 6 envios de pedido do mesmo IP em menos de 1 hora, espaçados por mais
    // de 1 minuto, então o 6º recebe 429; dado 3 envios no mesmo minuto, o 3º recebe 429.
    it('[CA-3.24] 6 envios espaçados por 2 min → 5 passam, o 6º recebe 429; depois de 1h volta', async () => {
      const ip = '203.0.113.10';
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        statuses.push((await send(ip, i)).status);
        clock.advance(2);
      }
      expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
      expect(await ctx.prisma.appointment.count()).toBe(5);
      // Outro IP não é afetado.
      expect((await send('203.0.113.11', 6)).status).toBe(201);
      clock.advance(61);
      expect((await send(ip, 7)).status).toBe(201);
    });

    it('[CA-3.24] 3 envios no mesmo minuto → o 3º recebe 429', async () => {
      const ip = '203.0.113.20';
      const statuses: number[] = [];
      for (let i = 0; i < 3; i++) statuses.push((await send(ip, i)).status);
      expect(statuses).toEqual([201, 201, 429]);
      expect(await ctx.prisma.appointment.count()).toBe(2);
    });
  });

  // Prova que o storage falso está de fato ligado (rota que já existe).
  it('o contador do rate limit segue o relógio falso', async () => {
    const get = () =>
      request(ctx.app.getHttpServer())
        .get('/public/availability?from=2026-11-09&to=2026-11-09')
        .set('X-Forwarded-For', '203.0.113.30');
    for (let i = 0; i < 60; i++) await get().expect(200);
    await get().expect(429);
    clock.advance(2);
    await get().expect(200);
  });
});
