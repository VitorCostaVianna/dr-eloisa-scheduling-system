import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import {
  DiscoveryService,
  MetadataScanner,
  ModulesContainer,
} from '@nestjs/core';
import request from 'supertest';
import * as argon2 from 'argon2';
import { createTestApp, loginAsDentist, TestApp } from '../support/app';
import { clinicInstant } from '../support/clock';
import { truncateAll } from '../support/db';
import { makeAppointment, seedProfessional } from '../support/factories';

describe('[CSRF] spec 10.1 — mutação só aceita JSON', () => {
  let ctx: TestApp;
  const email = 'csrf-e2e@example.com';
  const password = 'correct-horse-battery-staple';

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAll(ctx.prisma);
    await ctx.prisma.user.create({
      data: {
        email,
        passwordHash: await argon2.hash(password),
        role: 'DENTIST',
      },
    });
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  // CA-3.33: Dado qualquer rota de mutação da API, quando chega com Content-Type
  // form-urlencoded, multipart ou text/plain, então 415 e nada muda. Dado POST
  // /auth/refresh sem corpo e sem Content-Type, então funciona como hoje.
  it.each([
    [
      'application/x-www-form-urlencoded',
      `email=${encodeURIComponent(email)}&password=x`,
    ],
    ['multipart/form-data; boundary=x', '--x--'],
    ['text/plain', JSON.stringify({ email, password })],
  ])('[CA-3.33] POST /auth/login com %s → 415', async (type, body) => {
    const res = await request(ctx.app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', type)
      .send(body);
    expect(res.status).toBe(415);
    expect(res.body).toEqual({
      statusCode: 415,
      error: 'Unsupported Media Type',
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: expect.any(String),
    });
  });

  it('[CA-3.33] POST /auth/logout autenticado com text/plain → 415 e a sessão continua válida', async () => {
    const cookies = await loginAsDentist(ctx.app, email, password);

    const res = await request(ctx.app.getHttpServer())
      .post('/auth/logout')
      .set('Cookie', cookies)
      .set('Content-Type', 'text/plain')
      .send('x');
    expect(res.status).toBe(415);
    expect(res.body.code).toBe('UNSUPPORTED_MEDIA_TYPE');

    // "Nada muda": o logout não rodou, a sessão segue válida.
    await request(ctx.app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookies)
      .expect(200);
  });

  it('[CA-3.33] POST /auth/refresh sem corpo e sem Content-Type, com o cookie de um login → 201', async () => {
    const cookies = await loginAsDentist(ctx.app, email, password);

    const res = await request(ctx.app.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', cookies);
    expect(res.status).toBe(201);
    expect(res.get('Set-Cookie')).toBeDefined();
  });

  /** Toda rota POST/PUT/PATCH/DELETE registrada, pública ou não. */
  function mutationRoutes(): { method: string; path: string }[] {
    const discovery = new DiscoveryService(
      ctx.app.get(ModulesContainer, { strict: false }),
    );
    const scanner = new MetadataScanner();
    const first = (v: unknown): string => {
      const x: unknown = Array.isArray(v) ? v[0] : v;
      return typeof x === 'string' ? x : '';
    };
    const found: { method: string; path: string }[] = [];
    for (const { instance, metatype } of discovery.getControllers()) {
      if (!instance || !metatype) continue;
      const prefix = first(Reflect.getMetadata(PATH_METADATA, metatype));
      const proto = Object.getPrototypeOf(instance) as object;
      for (const name of scanner.getAllMethodNames(proto)) {
        const handler = (proto as Record<string, () => unknown>)[name];
        const id = Reflect.getMetadata(METHOD_METADATA, handler) as
          RequestMethod | undefined;
        if (id === undefined || id === RequestMethod.GET) continue;
        const path = [
          prefix,
          first(Reflect.getMetadata(PATH_METADATA, handler)),
        ]
          .flatMap((p) => p.split('/'))
          .filter(Boolean)
          .join('/');
        found.push({ method: RequestMethod[id], path: `/${path}` });
      }
    }
    return found;
  }

  // CA-3.33: qualquer rota de mutação, inclusive as públicas → 415 e nada muda.
  it.each([
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=x',
    'text/plain',
  ])(
    '[CA-3.33] toda rota de mutação com %s → 415 e o banco não muda',
    async (type) => {
      const { professionalId } = await seedProfessional(ctx.prisma);
      const cookies = await loginAsDentist(ctx.app);
      const token = 'tokenCsrf'.padEnd(43, 'c');
      const appointment = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'PENDING',
        source: 'PUBLIC',
        cancellationToken: token,
      });
      const snapshot = async () => ({
        appointments: await ctx.prisma.appointment.findMany(),
        patients: await ctx.prisma.patient.findMany(),
        events: await ctx.prisma.appointmentEvent.count(),
        blocks: await ctx.prisma.scheduleBlock.count(),
        overrides: await ctx.prisma.holidayOverride.count(),
        procedures: await ctx.prisma.service.count(),
        sessions: await ctx.prisma.refreshToken.count(),
      });
      const before = await snapshot();
      const routes = mutationRoutes();
      const labels = routes.map((r) => `${r.method} ${r.path}`);
      for (const known of [
        'POST /public/appointments',
        'POST /public/cancellation/lookup',
        'POST /public/cancellation/confirm',
        'POST /appointments/:id/approve',
        'PATCH /patients/:id',
        'DELETE /blocks/:id',
      ]) {
        expect(labels).toContain(known);
      }

      const failures: string[] = [];
      for (const route of routes) {
        const url = route.path.replace(/:(\w+)/g, (_m, name: string) =>
          name === 'date' ? '2026-12-08' : appointment.id,
        );
        const verb = route.method.toLowerCase() as
          'post' | 'patch' | 'put' | 'delete';
        const res = await request(ctx.app.getHttpServer())
          [verb](url)
          .set('Cookie', cookies)
          .set('Content-Type', type)
          .send(
            type.startsWith('multipart') ? '--x--' : `token=${token}&ids=x`,
          );
        if (res.status !== 415 || res.body?.code !== 'UNSUPPORTED_MEDIA_TYPE') {
          failures.push(`${route.method} ${route.path} -> ${res.status}`);
        }
      }
      expect(failures).toEqual([]);
      expect(await snapshot()).toEqual(before);
    },
  );
});
