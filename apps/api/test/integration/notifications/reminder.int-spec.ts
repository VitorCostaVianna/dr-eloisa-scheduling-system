import { NotificationDispatcherService } from '../../../src/notifications/application/notification-dispatcher.service';
import { ReminderPlannerService } from '../../../src/notifications/application/reminder-planner.service';
import { ApproveAppointmentService } from '../../../src/scheduling/application/approve-appointment.service';
import { RescheduleAppointmentService } from '../../../src/scheduling/application/reschedule-appointment.service';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { makeAppointment, seedProfessional } from '../../support/factories';

// Lembrete das 07:00 (RN-62, RN-63). 08/11 = domingo, 09/11 = segunda, 12/11 = quinta.
describe('Lembrete — integração', () => {
  let ctx: TestApp;
  let professionalId: string;

  const start = clinicInstant('2026-11-01 12:00');
  const at = (local: string) => {
    ctx.clock.current = clinicInstant(local);
    return ctx.clock.now();
  };
  const plan = async (local: string) =>
    ctx.app.get(ReminderPlannerService).run(at(local));
  const dispatch = async (local: string) =>
    ctx.app.get(NotificationDispatcherService).run(at(local));
  const reminders = () =>
    ctx.prisma.notification.findMany({
      where: { kind: 'reminder' },
      orderBy: { dedupeKey: 'asc' },
    });
  const key = (id: string, local: string) =>
    `reminder:${id}:${clinicInstant(local).toISOString()}`;
  const subjects = () => ctx.email.sent.map((m) => m.subject);

  const make = (
    startLocal: string,
    extra: Partial<Parameters<typeof makeAppointment>[1]> = {},
  ) =>
    makeAppointment(ctx.prisma, {
      professionalId,
      startAt: clinicInstant(startLocal),
      createdAt: start,
      status: 'CONFIRMED',
      contactName: 'Maria Silva',
      contactEmail: 'maria@example.com',
      ...extra,
    });

  /** Pedido de segunda 09/11 08:00 feito no domingo 08/11 09:00, aprovado às 10:00. */
  const approveAfterDue = async () => {
    const { id } = await make('2026-11-09 08:00', {
      status: 'PENDING',
      source: 'PUBLIC',
      createdAt: clinicInstant('2026-11-08 09:00'),
    });
    at('2026-11-08 10:00');
    await ctx.app
      .get(ApproveAppointmentService)
      .approve(professionalId, id, {});
    return id;
  };

  const reschedule = (id: string, startLocal: string, notifyPatient: boolean) =>
    ctx.app.get(RescheduleAppointmentService).reschedule(professionalId, id, {
      startAt: clinicInstant(startLocal).toISOString(),
      durationMinutes: 30,
      notifyPatient,
    });

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(start) });
  });

  beforeEach(async () => {
    ctx.clock.current = start;
    ctx.email.sent = [];
    ctx.email.failNext(0);
    await truncateAll(ctx.prisma);
    ({ professionalId } = await seedProfessional(ctx.prisma));
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  describe('[RN-63] e-mail com o horário depois do momento do lembrete', () => {
    // CA-4.8: Dado um pedido de segunda 09/11 08:00 aprovado no domingo 08/11 às 10:00
    // (depois do momento do lembrete, domingo 07:00), então existe Notification de
    // confirmação criada após dueAt e não há lembrete.
    it('[CA-4.8] aprovado domingo 10:00: há a confirmação e não há lembrete', async () => {
      const id = await approveAfterDue();

      const rows = await ctx.prisma.notification.findMany({
        where: { appointmentId: id },
      });
      expect(rows.map((r) => [r.kind, r.createdAt])).toEqual([
        ['confirmed', clinicInstant('2026-11-08 10:00')],
      ]);
      // Com a confirmação ainda PENDING…
      expect(await plan('2026-11-08 10:15')).toEqual({ planned: 0 });
      // …e depois de SENT.
      await dispatch('2026-11-08 10:16');
      expect(await plan('2026-11-08 10:30')).toEqual({ planned: 0 });
      expect(await reminders()).toEqual([]);
    });

    // CA-4.18: Dado o e-mail de confirmação FAILED (5 falhas) criado depois do dueAt, então
    // o lembrete ainda é enviado.
    it('[CA-4.18] confirmação FAILED não impede o lembrete', async () => {
      const id = await approveAfterDue();
      ctx.email.failNext(5);
      for (const t of ['10:00', '10:01', '10:06', '10:21', '11:21']) {
        await dispatch(`2026-11-08 ${t}`);
      }
      expect(
        (await ctx.prisma.notification.findMany()).map((r) => [
          r.kind,
          r.status,
          r.attempts,
        ]),
      ).toEqual([['confirmed', 'FAILED', 5]]);

      expect(await plan('2026-11-08 11:30')).toEqual({ planned: 1 });
      await dispatch('2026-11-08 11:31');

      expect((await reminders()).map((r) => [r.dedupeKey, r.status])).toEqual([
        [key(id, '2026-11-09 08:00'), 'SENT'],
      ]);
      expect(subjects()).toEqual(['Lembrete da sua consulta']);
    });

    // CA-4.16: Dado um CONFIRMED terça 10/11 14:00 com lembrete já enviado às 07:00, quando
    // a dentista o remarca às 09:00 para 15:00 do mesmo dia com aviso, então o paciente
    // recebe o e-mail de remarcação e não recebe novo lembrete. Repetindo sem aviso, então o
    // lembrete do novo horário (dedupeKey com 15:00) sai na próxima execução do job.
    const remindedAt7 = async () => {
      const { id } = await make('2026-11-10 14:00');
      expect(await plan('2026-11-10 07:00')).toEqual({ planned: 1 });
      await dispatch('2026-11-10 07:00');
      expect(subjects()).toEqual(['Lembrete da sua consulta']);
      ctx.email.sent = [];
      at('2026-11-10 09:00');
      return id;
    };

    it('[CA-4.16] remarcado com aviso: e-mail de remarcação e nenhum novo lembrete', async () => {
      const id = await remindedAt7();

      await reschedule(id, '2026-11-10 15:00', true);
      await dispatch('2026-11-10 09:00');
      expect(subjects()).toEqual(['Sua consulta foi remarcada']);

      expect(await plan('2026-11-10 09:15')).toEqual({ planned: 0 });
      expect((await reminders()).map((r) => r.dedupeKey)).toEqual([
        key(id, '2026-11-10 14:00'),
      ]);
    });

    it('[CA-4.16] remarcado sem aviso: sai o lembrete do novo horário', async () => {
      const id = await remindedAt7();

      await reschedule(id, '2026-11-10 15:00', false);

      expect(await plan('2026-11-10 09:15')).toEqual({ planned: 1 });
      await dispatch('2026-11-10 09:15');
      expect((await reminders()).map((r) => r.dedupeKey)).toEqual([
        key(id, '2026-11-10 14:00'),
        key(id, '2026-11-10 15:00'),
      ]);
      expect(subjects()).toEqual(['Lembrete da sua consulta']);
      expect(ctx.email.sent[0].text).toContain(
        'terça-feira, 10 de novembro, 15:00',
      );
    });

    // CA-4.17: Dado um CONFIRMED de quinta 12/11 14:00 remarcado na segunda 09/11 (antes do
    // dueAt de quinta 07:00) com aviso, então o lembrete de quinta 07:00 sai normalmente.
    it('[CA-4.17] remarcado com aviso antes do momento do lembrete: o lembrete sai', async () => {
      const { id } = await make('2026-11-12 14:00');
      at('2026-11-09 10:00');
      await reschedule(id, '2026-11-12 15:00', true);
      await dispatch('2026-11-09 10:00');
      ctx.email.sent = [];

      expect(await plan('2026-11-12 06:59')).toEqual({ planned: 0 });
      expect(await plan('2026-11-12 07:00')).toEqual({ planned: 1 });
      await dispatch('2026-11-12 07:00');

      expect((await reminders()).map((r) => r.dedupeKey)).toEqual([
        key(id, '2026-11-12 15:00'),
      ]);
      expect(subjects()).toEqual(['Lembrete da sua consulta']);
    });
  });

  describe('[RN-63] recuperação e sem repetição', () => {
    // CA-4.9: Dado o servidor desligado das 06:30 às 07:40, então os lembretes do dia saem
    // quando ele volta, desde que antes do início da consulta.
    it('[CA-4.9] volta às 07:40: saem os lembretes de consultas que ainda não começaram', async () => {
      // Já começou quando o servidor volta.
      await make('2026-11-10 07:30', { contactEmail: 'cedo@example.com' });
      const afternoon = await make('2026-11-10 14:00', {
        contactEmail: 'tarde@example.com',
      });
      const tomorrowMorning = await make('2026-11-11 08:00', {
        contactEmail: 'amanha@example.com',
      });
      // Tarde de amanhã: o momento dela é amanhã às 07:00.
      await make('2026-11-11 14:00', { contactEmail: 'depois@example.com' });

      expect(await plan('2026-11-10 07:40')).toEqual({ planned: 2 });
      await dispatch('2026-11-10 07:40');

      expect((await reminders()).map((r) => r.dedupeKey)).toEqual(
        [
          key(afternoon.id, '2026-11-10 14:00'),
          key(tomorrowMorning.id, '2026-11-11 08:00'),
        ].sort(),
      );
      expect((await reminders()).map((r) => r.createdAt)).toEqual([
        clinicInstant('2026-11-10 07:40'),
        clinicInstant('2026-11-10 07:40'),
      ]);
      expect(ctx.email.sent.map((m) => m.to).sort()).toEqual([
        'amanha@example.com',
        'tarde@example.com',
      ]);
    });

    // CA-4.10: Dado o job do lembrete rodando duas vezes, então cada consulta recebe um
    // lembrete (dedupeKey).
    it('[CA-4.10] duas execuções seguidas: um lembrete por consulta', async () => {
      const a = await make('2026-11-10 14:00');
      const b = await make('2026-11-10 15:00');

      expect(await plan('2026-11-10 07:00')).toEqual({ planned: 2 });
      expect(await plan('2026-11-10 07:15')).toEqual({ planned: 0 });
      await dispatch('2026-11-10 07:16');
      expect(await plan('2026-11-10 07:30')).toEqual({ planned: 0 });
      await dispatch('2026-11-10 07:31');

      expect((await reminders()).map((r) => r.dedupeKey)).toEqual(
        [key(a.id, '2026-11-10 14:00'), key(b.id, '2026-11-10 15:00')].sort(),
      );
      expect(ctx.email.sent).toHaveLength(2);
    });

    it('[CA-4.10] duas execuções ao mesmo tempo: um lembrete por consulta', async () => {
      await make('2026-11-10 14:00');
      await make('2026-11-10 15:00');
      const now = at('2026-11-10 07:00');
      const planner = ctx.app.get(ReminderPlannerService);

      const [x, y] = await Promise.all([planner.run(now), planner.run(now)]);

      expect(x.planned + y.planned).toBe(2);
      expect(await reminders()).toHaveLength(2);
    });

    // CA-4.11: Dado PENDING, CANCELLED ou qualquer status diferente de CONFIRMED, então
    // nenhum lembrete.
    it.each([
      'PENDING',
      'CANCELLED',
      'REJECTED',
      'EXPIRED',
      'COMPLETED',
      'NO_SHOW',
    ] as const)('[CA-4.11] %s não recebe lembrete', async (status) => {
      await make('2026-11-10 14:00', { status });

      expect(await plan('2026-11-10 07:00')).toEqual({ planned: 0 });
      expect(await reminders()).toEqual([]);
    });

    it('[CA-4.4] CONFIRMED sem e-mail não recebe lembrete', async () => {
      await make('2026-11-10 14:00', { contactEmail: null });

      expect(await plan('2026-11-10 07:00')).toEqual({ planned: 0 });
      expect(await reminders()).toEqual([]);
    });

    // CA-4.20: o fluxo do lembrete inteiro com o adaptador falso.
    it('[CA-4.20] lembrete com falha e retentativa pelo adaptador falso', async () => {
      await make('2026-11-10 14:00');
      expect(await plan('2026-11-10 07:00')).toEqual({ planned: 1 });
      ctx.email.failNext(1);

      expect(await dispatch('2026-11-10 07:00')).toEqual({
        sent: 0,
        failed: 1,
        skipped: 0,
      });
      expect(await dispatch('2026-11-10 07:01')).toEqual({
        sent: 1,
        failed: 0,
        skipped: 0,
      });

      expect(ctx.email.sent.map((m) => [m.to, m.subject])).toEqual([
        ['maria@example.com', 'Lembrete da sua consulta'],
      ]);
    });
  });
});
