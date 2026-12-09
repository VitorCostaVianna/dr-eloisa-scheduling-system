import { NotificationDispatcherService } from '../../../src/notifications/application/notification-dispatcher.service';
import { EmailSendError } from '../../../src/notifications/infra/email-sender';
import { FakeEmailSender } from '../../../src/notifications/infra/fake.email-sender';
import { DispatchJob } from '../../../src/notifications/jobs/dispatch.job';
import { ReminderJob } from '../../../src/notifications/jobs/reminder.job';
import {
  APPOINTMENT_READER,
  type AppointmentReader,
} from '../../../src/scheduling/contracts/appointment-reader';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import {
  makeAppointment,
  makeNotification,
  seedProfessional,
} from '../../support/factories';
import { captureLogs } from '../../support/logs';

// Despachante da outbox contra o Postgres de teste. "Agora" = segunda 09/11 12:00.
describe('Despacho de notificações — integração', () => {
  let ctx: TestApp;
  let professionalId: string;
  let logs: ReturnType<typeof captureLogs> | null = null;

  const now = clinicInstant('2026-11-09 12:00');
  const after = (minutes: number, from: Date = now) =>
    new Date(from.getTime() + minutes * 60_000);
  const secrets: Record<string, string> = {
    nome: 'Zuleica',
    'e-mail': 'zuleica.marcador',
    token: 'tokenMarcador',
  };
  const leakedIn = (text: string) =>
    Object.entries(secrets)
      .filter(([, v]) => text.includes(v))
      .map(([label]) => label);

  const run = async (at: Date = now) => {
    ctx.clock.current = at;
    return ctx.app.get(NotificationDispatcherService).run(at);
  };
  const rowOf = (id: string) =>
    ctx.prisma.notification.findUniqueOrThrow({ where: { id } });

  let slot = 0;
  /** CONFIRMED num horário próprio (sem sobreposição), com um `confirmed` vencido. */
  const makeDue = async (
    extra: Partial<Parameters<typeof makeAppointment>[1]> = {},
    kind = 'confirmed',
  ) => {
    slot += 1;
    const appointment = await makeAppointment(ctx.prisma, {
      professionalId,
      startAt: after(slot * 60, clinicInstant('2026-11-12 00:00')),
      contactName: 'Zuleica Marcador',
      contactEmail: 'zuleica.marcador@example.com',
      cancellationToken: `tokenMarcador${slot}`,
      ...extra,
    });
    const { id } = await makeNotification(ctx.prisma, {
      appointmentId: appointment.id,
      kind,
      nextAttemptAt: now,
    });
    return { id, appointmentId: appointment.id };
  };

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
  });

  beforeEach(async () => {
    ctx.clock.current = now;
    ctx.email.sent = [];
    ctx.email.failNext(0);
    await truncateAll(ctx.prisma);
    ({ professionalId } = await seedProfessional(ctx.prisma));
  });

  afterEach(() => {
    logs?.restore();
    logs = null;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  describe('[RN-60] envio', () => {
    it('envia com o id da notificação como chave de idempotência e marca SENT', async () => {
      const { id } = await makeDue();

      expect(await run()).toEqual({ sent: 1, failed: 0, skipped: 0 });

      expect(ctx.email.sent.map((m) => [m.to, m.idempotencyKey])).toEqual([
        ['zuleica.marcador@example.com', id],
      ]);
      expect(await rowOf(id)).toMatchObject({
        status: 'SENT',
        attempts: 1,
        sentAt: now,
        lastError: null,
      });
      expect(await run(after(60))).toEqual({ sent: 0, failed: 0, skipped: 0 });
      expect(ctx.email.sent).toHaveLength(1);
    });

    it('não envia antes de nextAttemptAt nem linha SENT ou FAILED', async () => {
      const { appointmentId } = await makeDue();
      await ctx.prisma.notification.deleteMany();
      for (const [status, at] of [
        ['PENDING', after(1)],
        ['SENT', now],
        ['FAILED', now],
      ] as const) {
        await makeNotification(ctx.prisma, {
          appointmentId,
          kind: 'confirmed',
          dedupeKey: `confirmed:${status}`,
          status,
          nextAttemptAt: at,
        });
      }

      expect(await run()).toEqual({ sent: 0, failed: 0, skipped: 0 });
      expect(ctx.email.sent).toEqual([]);
    });
  });

  // CA-4.12: … a notificação fica PENDING com retentativa e, depois de 5 falhas, FAILED, sem
  // dado pessoal em lastError nem no log.
  describe('[RN-60] retentativa', () => {
    it('[CA-4.12] espera 1, 5, 15 e 60 min; a 5ª falha vira FAILED e não tenta mais', async () => {
      const { id } = await makeDue();
      ctx.email.failNext(100);
      logs = captureLogs(ctx.app);
      const send = jest.spyOn(ctx.email, 'send');
      let at = now;

      for (const [attempt, wait] of [
        [1, 1],
        [2, 5],
        [3, 15],
        [4, 60],
      ]) {
        expect(await run(at)).toEqual({ sent: 0, failed: 1, skipped: 0 });
        const row = await rowOf(id);
        expect(row).toMatchObject({
          status: 'PENDING',
          attempts: attempt,
          nextAttemptAt: after(wait, at),
          sentAt: null,
        });
        expect(row.lastError).toContain('EmailSendError');
        expect(leakedIn(row.lastError!)).toEqual([]);
        // Um segundo antes do prazo: nada.
        expect(await run(after(wait - 1 / 60, at))).toEqual({
          sent: 0,
          failed: 0,
          skipped: 0,
        });
        at = after(wait, at);
      }

      expect(await run(at)).toEqual({ sent: 0, failed: 1, skipped: 0 });
      const failed = await rowOf(id);
      expect(failed).toMatchObject({
        status: 'FAILED',
        attempts: 5,
        sentAt: null,
      });
      expect(leakedIn(failed.lastError!)).toEqual([]);
      expect(await run(after(24 * 60, at))).toEqual({
        sent: 0,
        failed: 0,
        skipped: 0,
      });
      expect(send).toHaveBeenCalledTimes(5);
      expect(leakedIn(logs.text())).toEqual([]);
    });

    it('[CA-4.12] lastError guarda o status HTTP do provedor', async () => {
      const { id } = await makeDue();
      jest.spyOn(ctx.email, 'send').mockRejectedValue(new EmailSendError(503));

      await run();

      expect((await rowOf(id)).lastError).toContain('503');
    });

    it('[CA-4.12] erro com dado pessoal na mensagem não chega a lastError nem ao log', async () => {
      const { id } = await makeDue();
      jest
        .spyOn(ctx.email, 'send')
        .mockRejectedValue(
          new Error(
            'recusado: Zuleica <zuleica.marcador@example.com> tokenMarcador',
          ),
        );
      logs = captureLogs(ctx.app);

      expect(await run()).toEqual({ sent: 0, failed: 1, skipped: 0 });

      const row = await rowOf(id);
      expect(row.status).toBe('PENDING');
      expect(row.lastError).toEqual(expect.any(String));
      expect(leakedIn(row.lastError!)).toEqual([]);
      expect(leakedIn(logs.text())).toEqual([]);
    });

    it('[CA-4.12] a falha de uma linha não impede as outras', async () => {
      await makeDue();
      await makeDue();
      await makeDue();
      ctx.email.failNext(1);

      expect(await run()).toEqual({ sent: 2, failed: 1, skipped: 0 });
      expect(ctx.email.sent).toHaveLength(2);
    });

    // CA-4.20: Dado o adaptador de e-mail trocado por um falso em teste, então todo o fluxo
    // (outbox, retentativa, lembrete) funciona sem tocar no código de domínio.
    it('[CA-4.20] com o adaptador falso: falha, retentativa e entrega', async () => {
      expect(ctx.email).toBeInstanceOf(FakeEmailSender);
      const { id } = await makeDue();
      ctx.email.failNext(1);

      expect(await run()).toEqual({ sent: 0, failed: 1, skipped: 0 });
      expect(await run(after(1))).toEqual({ sent: 1, failed: 0, skipped: 0 });

      expect(ctx.email.sent).toHaveLength(1);
      expect(await rowOf(id)).toMatchObject({ status: 'SENT', attempts: 2 });
    });
  });

  describe('[RN-60] duas execuções ao mesmo tempo', () => {
    /** Envio lento, para as duas execuções se sobreporem de verdade. */
    const slowSend = () => {
      const original: FakeEmailSender['send'] = ctx.email.send.bind(ctx.email);
      jest.spyOn(ctx.email, 'send').mockImplementation(async (message) => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return original(message);
      });
    };
    const keys = () => ctx.email.sent.map((m) => m.idempotencyKey).sort();

    it('[CA-4.12] cada linha é enviada exatamente uma vez (Review Focus 1)', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 30; i++) ids.push((await makeDue()).id);
      slowSend();

      const [a, b] = await Promise.all([run(), run()]);

      expect(a.sent + b.sent).toBe(30);
      expect(a.failed + b.failed).toBe(0);
      expect(keys()).toEqual([...ids].sort());
      const rows = await ctx.prisma.notification.findMany();
      expect(rows.filter((r) => r.status === 'SENT')).toHaveLength(30);
      expect(rows.filter((r) => r.attempts !== 1)).toEqual([]);
    });

    it('o lote é de 20 por execução', async () => {
      for (let i = 0; i < 25; i++) await makeDue();

      expect(await run()).toEqual({ sent: 20, failed: 0, skipped: 0 });
      expect(await run()).toEqual({ sent: 5, failed: 0, skipped: 0 });
    });

    it('a linha reservada fica fora de alcance por 5 min', async () => {
      const { id } = await makeDue();
      let during: { nextAttemptAt: Date; attempts: number } | null = null;
      jest.spyOn(ctx.email, 'send').mockImplementation(async () => {
        during = await rowOf(id);
      });

      await run();

      expect(during).toMatchObject({ nextAttemptAt: after(5), attempts: 1 });
    });
  });

  describe('[RN-60] linha que não deve mais ser enviada (Review Focus 2)', () => {
    const expectSkipped = async (id: string) => {
      expect(await rowOf(id)).toMatchObject({
        status: 'SENT',
        lastError: 'SKIPPED_STALE',
      });
      expect(await run(after(24 * 60))).toEqual({
        sent: 0,
        failed: 0,
        skipped: 0,
      });
    };

    it('[CA-4.4] agendamento que ficou sem e-mail: SKIPPED_STALE, sem retentativa', async () => {
      const { id } = await makeDue({
        contactEmail: null,
        cancellationToken: null,
      });

      expect(await run()).toEqual({ sent: 0, failed: 0, skipped: 1 });
      expect(ctx.email.sent).toEqual([]);
      await expectSkipped(id);
    });

    it('agendamento expurgado antes do envio: a linha some junto, sem erro', async () => {
      const { appointmentId } = await makeDue();
      await ctx.prisma.appointment.delete({ where: { id: appointmentId } });

      expect(await run()).toEqual({ sent: 0, failed: 0, skipped: 0 });
      expect(await ctx.prisma.notification.count()).toBe(0);
    });

    it('agendamento expurgado entre a reserva e o envio: sem erro e sem travar as outras', async () => {
      const gone = await makeDue();
      const kept = await makeDue();
      const reader = ctx.app.get<AppointmentReader>(APPOINTMENT_READER);
      const original: AppointmentReader['getSnapshot'] =
        reader.getSnapshot.bind(reader);
      jest.spyOn(reader, 'getSnapshot').mockImplementation(async (id) => {
        if (id === gone.appointmentId) {
          await ctx.prisma.appointment.deleteMany({ where: { id } });
        }
        return original(id);
      });

      const result = await run();

      expect(result).toMatchObject({ sent: 1, failed: 0 });
      expect(ctx.email.sent.map((m) => m.idempotencyKey)).toEqual([kept.id]);
      expect(
        (await ctx.prisma.notification.findMany()).map((r) => r.id),
      ).toEqual([kept.id]);
    });

    // Lembrete obsoleto: a chave aponta um horário que não vale mais.
    const TOMORROW_14 = clinicInstant('2026-11-10 14:00');
    const reminderAt = clinicInstant('2026-11-10 07:00');
    const makeReminder = async () => {
      const appointment = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: TOMORROW_14,
        contactEmail: 'zuleica.marcador@example.com',
      });
      const { id } = await makeNotification(ctx.prisma, {
        appointmentId: appointment.id,
        kind: 'reminder',
        dedupeKey: `reminder:${appointment.id}:${TOMORROW_14.toISOString()}`,
        nextAttemptAt: reminderAt,
      });
      return { id, appointmentId: appointment.id };
    };

    it('lembrete ainda válido é enviado', async () => {
      await makeReminder();

      expect(await run(reminderAt)).toEqual({
        sent: 1,
        failed: 0,
        skipped: 0,
      });
      expect(ctx.email.sent.map((m) => m.subject)).toEqual([
        'Lembrete da sua consulta',
      ]);
    });

    it.each([
      [
        'remarcado',
        {
          startAt: clinicInstant('2026-11-10 15:00'),
          endAt: clinicInstant('2026-11-10 15:30'),
        },
      ],
      ['cancelado', { status: 'CANCELLED' as const }],
      ['sem e-mail', { contactEmail: null }],
    ])(
      '[CA-4.11] lembrete de agendamento %s depois de planejado: SKIPPED_STALE',
      async (_label, change) => {
        const { id, appointmentId } = await makeReminder();
        await ctx.prisma.appointment.update({
          where: { id: appointmentId },
          data: change,
        });

        expect(await run(reminderAt)).toEqual({
          sent: 0,
          failed: 0,
          skipped: 1,
        });
        expect(ctx.email.sent).toEqual([]);
        await expectSkipped(id);
      },
    );

    it('lembrete que só seria enviado depois do início: SKIPPED_STALE', async () => {
      const { id } = await makeReminder();

      expect(await run(TOMORROW_14)).toEqual({
        sent: 0,
        failed: 0,
        skipped: 1,
      });
      await expectSkipped(id);
    });
  });

  describe('[RN-63] jobs', () => {
    const finished = (text: string) =>
      text
        .split('\n')
        .filter((l) => l.includes('job.finished'))
        .map((l) => JSON.parse(l) as Record<string, unknown>);

    it('notification-dispatch: job.finished com contagens, sem dado pessoal', async () => {
      await makeDue();
      await makeDue();
      ctx.email.failNext(1);
      logs = captureLogs(ctx.app);

      await ctx.app.get(DispatchJob).handle();

      expect(finished(logs.text())).toEqual([
        expect.objectContaining({
          job: 'notification-dispatch',
          sent: 1,
          failed: 1,
          durationMs: expect.any(Number) as number,
        }),
      ]);
      expect(leakedIn(logs.text())).toEqual([]);
    });

    it('reminder-planner: job.finished com planned, sem dado pessoal', async () => {
      await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 14:00'),
        contactName: 'Zuleica Marcador',
        contactEmail: 'zuleica.marcador@example.com',
      });
      logs = captureLogs(ctx.app);

      await ctx.app.get(ReminderJob).handle();

      expect(finished(logs.text())).toEqual([
        expect.objectContaining({
          job: 'reminder-planner',
          planned: 1,
          durationMs: expect.any(Number) as number,
        }),
      ]);
      expect(leakedIn(logs.text())).toEqual([]);
    });
  });
});
