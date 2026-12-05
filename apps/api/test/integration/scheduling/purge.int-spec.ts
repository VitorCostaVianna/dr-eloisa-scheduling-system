import type { AppointmentStatus } from '@prisma/client';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { AppointmentPurgeService } from '../../../src/scheduling/application/appointment-purge.service';
import { PublicBookingService } from '../../../src/scheduling/application/public-booking.service';
import { PatientRepository } from '../../../src/scheduling/infra/patient.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makeAppointmentEvent,
  makeNotification,
  makePatient,
  seedProfessional,
} from '../../support/factories';
import { makePublicBookingBody } from '../../support/public-booking';

// Expurgo (T14) contra o Postgres de teste; "agora" = segunda 16/11 08:00.
describe('Expurgo de encerrados — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let purging: AppointmentPurgeService;
  let booking: PublicBookingService;
  let patients: PatientRepository;
  let professionalId: string;
  let slot: number;

  const now = clinicInstant('2026-11-16 08:00');
  const OLD = clinicInstant('2026-11-09 07:59'); // 7 dias e 1 minuto
  const RECENT = clinicInstant('2026-11-10 08:00'); // 6 dias
  const PHONE = '+5531988887777';
  const PURGEABLE = ['REJECTED', 'CANCELLED', 'EXPIRED'] as const;
  const KEPT = ['PENDING', 'CONFIRMED', 'COMPLETED', 'NO_SHOW'] as const;

  /** `async` para o throw síncrono do esqueleto virar rejeição. */
  const purge = async (at: Date = now) => purging.run(at);

  /** Agendamento com um AppointmentEvent e uma Notification; um dia por chamada. */
  const make = async (
    status: AppointmentStatus,
    closedAt: Date | null,
    patientId?: string,
  ) => {
    slot += 1;
    const startAt = new Date(
      clinicInstant('2026-09-01 09:00').getTime() + slot * 86_400_000,
    );
    const owner = patientId ?? (await makePatient(prisma)).id;
    const { id } = await makeAppointment(prisma, {
      professionalId,
      startAt,
      status,
      closedAt,
      patientId: owner,
    });
    await makeAppointmentEvent(prisma, { appointmentId: id, toStatus: status });
    await makeNotification(prisma, { appointmentId: id, nextAttemptAt: now });
    return { id, patientId: owner };
  };

  const traceOf = async (a: { id: string; patientId: string }) => ({
    appointment: await prisma.appointment.count({ where: { id: a.id } }),
    events: await prisma.appointmentEvent.count({
      where: { appointmentId: a.id },
    }),
    notifications: await prisma.notification.count({
      where: { appointmentId: a.id },
    }),
    patient: await prisma.patient.count({ where: { id: a.patientId } }),
  });
  const GONE = { appointment: 0, events: 0, notifications: 0, patient: 0 };
  const WHOLE = { appointment: 1, events: 1, notifications: 1, patient: 1 };

  const totals = async () => ({
    appointments: await prisma.appointment.count(),
    events: await prisma.appointmentEvent.count(),
    notifications: await prisma.notification.count(),
    patients: await prisma.patient.count(),
  });

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    purging = ctx.app.get(AppointmentPurgeService);
    booking = ctx.app.get(PublicBookingService);
    patients = ctx.app.get(PatientRepository);
  });

  beforeEach(async () => {
    slot = 0;
    ctx.clock.current = now;
    await truncateAll(prisma);
    ({ professionalId } = await seedProfessional(prisma));
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await truncateAll(prisma);
    await ctx.app.close();
  });

  describe('[RN-70] expurgo após 7 dias do encerramento', () => {
    // CA-3.29: Dado agendamentos REJECTED, CANCELLED e EXPIRED com closedAt há 7 dias e 1
    // minuto, e outros com closedAt há 6 dias, quando o job de expurgo roda, então os
    // primeiros somem junto com seus AppointmentEvent e Notification, e os outros ficam.
    // PENDING, CONFIRMED, COMPLETED e NO_SHOW nunca são apagados, qualquer que seja a idade.
    it('[CA-3.29] 7d+1min somem com eventos e notificações; 6 dias ficam; ativos antigos ficam', async () => {
      const old: Awaited<ReturnType<typeof make>>[] = [];
      const recent: Awaited<ReturnType<typeof make>>[] = [];
      const kept: Awaited<ReturnType<typeof make>>[] = [];
      for (const status of PURGEABLE) old.push(await make(status, OLD));
      for (const status of PURGEABLE) recent.push(await make(status, RECENT));
      // closedAt antigo mesmo nos ativos: só o status os protege.
      for (const status of KEPT) {
        kept.push(await make(status, clinicInstant('2020-01-01 09:00')));
        kept.push(await make(status, null));
      }
      const events = captureEvents(ctx.app);
      try {
        expect(await purge()).toEqual({
          purgedAppointments: 3,
          purgedPatients: 3,
        });
        expect(events.list()).toEqual([]);
      } finally {
        events.restore();
      }
      for (const a of old) expect(await traceOf(a)).toEqual(GONE);
      for (const a of [...recent, ...kept]) {
        expect(await traceOf(a)).toEqual(WHOLE);
      }
      expect(await totals()).toEqual({
        appointments: 11,
        events: 11,
        notifications: 11,
        patients: 11,
      });
    });

    it('[CA-3.29] borda: closedAt há 7 dias exatos entra; 1 ms a menos fica', async () => {
      const exact = clinicInstant('2026-11-09 08:00');
      const on = await make('CANCELLED', exact);
      const after = await make('CANCELLED', new Date(exact.getTime() + 1));
      expect(await purge()).toEqual({
        purgedAppointments: 1,
        purgedPatients: 1,
      });
      expect(await traceOf(on)).toEqual(GONE);
      expect(await traceOf(after)).toEqual(WHOLE);
    });

    it('rodar duas vezes não apaga mais nada', async () => {
      await make('REJECTED', OLD);
      await make('REJECTED', RECENT);
      await purge();
      const before = await totals();
      expect(await purge()).toEqual({
        purgedAppointments: 0,
        purgedPatients: 0,
      });
      expect(await totals()).toEqual(before);
    });

    it('falha ao apagar o paciente desfaz o expurgo inteiro (uma transação)', async () => {
      await make('EXPIRED', OLD);
      const before = await totals();
      jest
        .spyOn(patients, 'deleteOrphans')
        .mockImplementation(() => Promise.reject(new Error('falha injetada')));
      await expect(purge()).rejects.toThrow('falha injetada');
      expect(await totals()).toEqual(before);
    });
  });

  describe('[RN-70] paciente órfão', () => {
    // CA-3.30: Dado um paciente cujo único agendamento foi expurgado, então o Patient é
    // apagado; dado um paciente com outro agendamento (de qualquer status não expurgado),
    // então o Patient fica.
    it('[CA-3.30] único agendamento expurgado → Patient apagado', async () => {
      const a = await make('CANCELLED', OLD);
      expect(await purge()).toEqual({
        purgedAppointments: 1,
        purgedPatients: 1,
      });
      expect(await prisma.patient.count({ where: { id: a.patientId } })).toBe(
        0,
      );
    });

    it('[CA-3.30] dois agendamentos expurgados do mesmo paciente → Patient apagado e contado uma vez', async () => {
      const a = await make('CANCELLED', OLD);
      await make('REJECTED', OLD, a.patientId);
      expect(await purge()).toEqual({
        purgedAppointments: 2,
        purgedPatients: 1,
      });
      expect(await prisma.patient.count()).toBe(0);
    });

    it.each<[AppointmentStatus, Date | null]>([
      ['PENDING', null],
      ['CONFIRMED', null],
      ['COMPLETED', null],
      ['NO_SHOW', null],
      ['CANCELLED', RECENT],
      ['REJECTED', RECENT],
      ['EXPIRED', RECENT],
    ])(
      '[CA-3.30] com outro agendamento %s não expurgado → Patient fica',
      async (status, closedAt) => {
        const purged = await make('CANCELLED', OLD);
        const other = await make(status, closedAt, purged.patientId);
        expect(await purge()).toEqual({
          purgedAppointments: 1,
          purgedPatients: 0,
        });
        expect(await traceOf(other)).toEqual(WHOLE);
        expect(
          await prisma.appointment.count({ where: { id: purged.id } }),
        ).toBe(0);
      },
    );

    it('só apaga pacientes dos agendamentos expurgados nesta execução', async () => {
      const bystander = await makePatient(prisma);
      await make('CANCELLED', OLD);
      await purge();
      expect(
        (await prisma.patient.findMany({ select: { id: true } })).map(
          (p) => p.id,
        ),
      ).toEqual([bystander.id]);
    });
  });

  describe('[RN-70] pedido novo durante o expurgo', () => {
    const seedPurgeable = async () => {
      const patient = await makePatient(prisma, { phone: PHONE });
      await make('CANCELLED', OLD, patient.id);
    };
    const request = async () =>
      booking.create(
        makePublicBookingBody({
          startAt: clinicInstant('2026-11-23 10:00').toISOString(),
          phone: '(31) 98888-7777',
        }),
      );
    const expectBookedWithPatient = async (id: string) => {
      const rows = await prisma.appointment.findMany({
        include: { patient: true },
      });
      expect(rows.map((r) => [r.id, r.status, r.patient.phone])).toEqual([
        [id, 'PENDING', PHONE],
      ]);
      expect(await prisma.patient.count()).toBe(1);
    };

    // CA-3.30: Dado um pedido novo do mesmo telefone chegando durante o expurgo, então o
    // pedido é criado sem erro (o paciente é recriado ou mantido — sem FK quebrada).
    it('[CA-3.30] expurgo e pedido do mesmo telefone ao mesmo tempo: os dois concluem, sem FK quebrada', async () => {
      await seedPurgeable();
      const [purged, booked] = await Promise.allSettled([purge(), request()]);
      if (purged.status === 'rejected') throw purged.reason;
      if (booked.status === 'rejected') throw booked.reason;
      expect(purged.value.purgedAppointments).toBe(1);
      await expectBookedWithPatient(booked.value.id);
    });

    it('[CA-3.30] pedido que chega com o expurgo no meio espera o lock da agenda e é criado', async () => {
      await seedPurgeable();
      const original: PatientRepository['deleteOrphans'] =
        patients.deleteOrphans.bind(patients);
      let reached!: () => void;
      const paused = new Promise<void>((r) => (reached = r));
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      jest
        .spyOn(patients, 'deleteOrphans')
        .mockImplementation(async (tx, ids) => {
          reached();
          await gate;
          return original(tx, ids);
        });
      const purged = purge();
      let booked: ReturnType<typeof request> | undefined;
      let settled = false;
      try {
        // Se o expurgo falhar antes de chegar aqui, a falha aparece em vez de um timeout.
        await Promise.race([paused, purged]);
        booked = request();
        void booked.then(
          () => (settled = true),
          () => (settled = true),
        );
        const waiting = async () => {
          const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_locks
            WHERE locktype = 'advisory' AND NOT granted`;
          return n > 0;
        };
        for (let i = 0; i < 300 && !settled && !(await waiting()); i++) {
          await new Promise((r) => setTimeout(r, 10));
        }
        expect({ settled, waiting: await waiting() }).toEqual({
          settled: false,
          waiting: true,
        });
      } finally {
        release();
      }
      expect(await purged).toEqual({
        purgedAppointments: 1,
        purgedPatients: 1,
      });
      await expectBookedWithPatient((await booked).id);
    });
  });
});
