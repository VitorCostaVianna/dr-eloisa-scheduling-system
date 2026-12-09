import { EventEmitter2 } from '@nestjs/event-emitter';
import request from 'supertest';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { makeAppointment, seedProfessional } from '../../support/factories';
import { captureLogs } from '../../support/logs';

// As asserções comparam rótulos, nunca valores.
describe('Token do link fora do log (e2e)', () => {
  let ctx: TestApp;
  let logs: ReturnType<typeof captureLogs>;
  let professionalId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    await truncateAll(ctx.prisma);
    ({ professionalId } = await seedProfessional(ctx.prisma));
    logs = captureLogs(ctx.app);
  });

  afterAll(async () => {
    logs.restore();
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  describe('[RN-51] o token só trafega no corpo', () => {
    // CA-3.21: [...] o log da API não contém o token.
    it('[CA-3.21] lookup, confirm, repetição, link inválido, 400, 415 e listener com falha: nem token nem dado pessoal no log', async () => {
      const token = 'tokenMarcadorValido'.padEnd(43, 'Q');
      const missing = 'tokenMarcadorInexistente'.padEnd(43, 'W');
      const tooLong = 'tokenMarcadorLongo'.padEnd(300, 'E');
      const form = 'tokenMarcadorFormulario';
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
        contactName: 'Zuleica Marcador',
        contactEmail: 'zuleica.marcador@example.com',
        notes: 'observacao-marcador',
        cancellationToken: token,
      });
      const send = (path: string, body: object) =>
        request(ctx.app.getHttpServer())
          .post(`/public/cancellation/${path}`)
          .send(body);
      const emitter = ctx.app.get(EventEmitter2);
      const listener = (): void => {
        throw new Error(`falha ${token}`.replace(token, 'zuleica.marcador'));
      };
      emitter.on(AppointmentEvents.Cancelled, listener);

      expect((await send('lookup', { token })).status).toBe(200);
      // Falha de listener depois do commit não desfaz nem vira 500.
      expect((await send('confirm', { token })).status).toBe(200);
      emitter.off(AppointmentEvents.Cancelled, listener);
      expect((await send('confirm', { token })).status).toBe(409);
      expect((await send('lookup', { token: missing })).status).toBe(404);
      expect((await send('confirm', { token: missing })).status).toBe(404);
      expect((await send('lookup', { token: tooLong })).status).toBe(400);
      expect((await send('confirm', { token, extra: 1 })).status).toBe(400);
      await request(ctx.app.getHttpServer())
        .post('/public/cancellation/confirm')
        .type('form')
        .send(`token=${form}`)
        .expect(415);
      expect(
        (
          await ctx.prisma.appointment.findUniqueOrThrow({
            where: { id: a.id },
          })
        ).status,
      ).toBe('CANCELLED');

      // A linha da resposta sai no 'finish', que pode vir depois do supertest resolver.
      await new Promise((r) => setTimeout(r, 200));
      const log = logs.text();
      expect(log.includes('/public/cancellation/lookup')).toBe(true);
      expect(log.includes('/public/cancellation/confirm')).toBe(true);
      const secrets: Record<string, string> = {
        'token válido': token,
        'prefixo de qualquer token': 'tokenMarcador',
        'dado do contato': 'zuleica',
        nome: 'Zuleica',
        observação: 'observacao-marcador',
      };
      const leaked = (haystack: string) =>
        Object.entries(secrets)
          .filter(([, v]) => haystack.includes(v))
          .map(([label]) => label);
      expect(leaked(log)).toEqual([]);
      const events = await ctx.prisma.appointmentEvent.findMany();
      expect(events).toHaveLength(1);
      const dump = JSON.stringify(events, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      );
      expect(leaked(dump)).toEqual([]);
    });
  });
});
