import { EventEmitter2 } from '@nestjs/event-emitter';
import { Logger, PinoLogger } from 'nestjs-pino';
import { symbols } from 'pino';
import request from 'supertest';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { createTestApp, loginAsDentist, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makePatient,
  seedProfessional,
} from '../../support/factories';

// Mesmo padrão de public-booking-log: captura o destino do pino e o console. As asserções
// comparam rótulos, nunca valores.
describe('Dados pessoais fora do log e dos eventos nas decisões (e2e)', () => {
  let ctx: TestApp;
  let professionalId: string;
  let cookie: string[];
  const written: string[] = [];
  const restores: (() => void)[] = [];

  beforeAll(async () => {
    ctx = await createTestApp({
      clock: new FixedClock(clinicInstant('2026-11-02 08:00')),
    });
    ctx.app.useLogger(ctx.app.get(Logger));
    await truncateAll(ctx.prisma);
    ({ professionalId } = await seedProfessional(ctx.prisma));
    cookie = await loginAsDentist(ctx.app);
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

  describe('[RN-38] nenhum dado pessoal em log, AppointmentEvent ou evento', () => {
    it('editar, aprovar, recusar, lote, atualizar cadastro, recusas e listener com falha', async () => {
      const patient = await makePatient(ctx.prisma, {
        name: 'Zuleica Marcador',
        phone: '+5531977771234',
        email: 'zuleica.marcador@example.com',
      });
      const make = (local: string, tag: string) =>
        makeAppointment(ctx.prisma, {
          professionalId,
          patientId: patient.id,
          startAt: clinicInstant(local),
          createdAt: clinicInstant('2026-11-02 07:00'),
          status: 'PENDING',
          source: 'PUBLIC',
          contactName: 'Zuleica Marcador',
          contactEmail: 'zuleica.marcador@example.com',
          notes: 'observacao-marcador-Kp3',
          cancellationToken: `token-marcador-${tag}`.padEnd(43, 'q'),
        });
      const a = await make('2026-11-09 09:00', 'a');
      const b = await make('2026-11-09 10:00', 'b');
      const c = await make('2026-11-09 14:00', 'c');
      const http = () => request(ctx.app.getHttpServer());
      const post = (url: string, body: object) =>
        http().post(url).set('Cookie', cookie).send(body);
      const patch = (url: string, body: object) =>
        http().patch(url).set('Cookie', cookie).send(body);
      const events = captureEvents(ctx.app);
      const emitter = ctx.app.get(EventEmitter2);
      const listener = (): void => {
        throw new Error('falha zuleica.marcador@example.com');
      };
      emitter.on(AppointmentEvents.Confirmed, listener);
      emitter.on(AppointmentEvents.Rejected, listener);

      const edited = await patch(`/appointments/${a.id}/contact`, {
        contactEmail: 'zuleica.nova@example.com',
        notes: 'observacao-nova-Lm8',
      });
      expect(edited.status).toBe(200);
      expect((await post(`/appointments/${a.id}/approve`, {})).status).toBe(
        200,
      );
      const rejected = await post(`/appointments/${b.id}/reject`, {
        rejectionMessage: 'justificativa-marcador-Vv2',
      });
      expect(rejected.status).toBe(200);
      const batch = await post('/appointments/reject-batch', {
        ids: [c.id, a.id],
      });
      expect(batch.status).toBe(200);
      expect((await post(`/appointments/${a.id}/approve`, {})).status).toBe(
        409,
      );
      const invalid = await post(`/appointments/${c.id}/reject`, {
        rejectionMessage: 'justificativa-marcador-Vv2'.repeat(30),
      });
      expect(invalid.status).toBe(400);
      const updated = await patch(`/patients/${patient.id}`, {
        name: 'Zuleica Renomeada',
        email: 'zuleica.nova@example.com',
      });
      expect(updated.status).toBe(200);

      emitter.off(AppointmentEvents.Confirmed, listener);
      emitter.off(AppointmentEvents.Rejected, listener);
      const emitted = JSON.stringify(events.list());
      events.restore();

      // A linha da resposta sai no 'finish', que pode vir depois do supertest resolver.
      await new Promise((r) => setTimeout(r, 200));
      const log = written.join('');
      expect(log.includes('/approve')).toBe(true);
      const rows = await ctx.prisma.appointmentEvent.findMany();
      // edição + aprovação + recusa + lote (só o c).
      expect(rows).toHaveLength(4);
      // `seq` é BigInt (ADR 038): sem o replacer o JSON.stringify lança.
      const dump = JSON.stringify(rows, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      );
      const secrets: Record<string, string> = {
        nome: 'Zuleica',
        telefone: '977771234',
        'e-mail': 'zuleica.',
        observação: 'observacao-',
        justificativa: 'justificativa-marcador',
        token: 'token-marcador',
      };
      const leaked = (haystack: string) =>
        Object.entries(secrets)
          .filter(([, v]) => haystack.includes(v))
          .map(([label]) => label);
      expect(leaked(log)).toEqual([]);
      expect(leaked(dump)).toEqual([]);
      expect(leaked(emitted)).toEqual([]);
    });
  });
});
