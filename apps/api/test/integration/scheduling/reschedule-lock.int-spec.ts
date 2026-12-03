import { randomUUID } from 'node:crypto';
import { DomainError } from '../../../src/common/errors/domain-error';
import { lockSchedule } from '../../../src/common/prisma/advisory-lock';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { CancelAppointmentService } from '../../../src/scheduling/application/cancel-appointment.service';
import { DirectBookingService } from '../../../src/scheduling/application/direct-booking.service';
import { EditAppointmentContactService } from '../../../src/scheduling/application/edit-appointment-contact.service';
import { RescheduleAppointmentService } from '../../../src/scheduling/application/reschedule-appointment.service';
import { ScheduleConfigService } from '../../../src/scheduling/application/schedule-config.service';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { makeAppointment, seedProfessional } from '../../support/factories';

// Dívida pré-fatia 3, item 1: a remarcação pega lockSchedule como primeira instrução da
// transação, e o deadlock 40P01 entre remarcação, marcação e bloqueio deixa de acontecer
// (o caso teórico com contato/desfecho está na arquitetura §2.8). Postgres real;
// "agora" = segunda 09/11 08:00. Onde há ordem entre transações, a prova é o estado do
// Postgres (pg_locks / pg_stat_activity), nunca um tempo de espera.
describe('Remarcação sob o lock da agenda — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let rescheduling: RescheduleAppointmentService;
  let config: ScheduleConfigService;
  let booking: DirectBookingService;
  let professionalId: string;

  const now = clinicInstant('2026-11-09 08:00');
  const iso = (local: string) => clinicInstant(local).toISOString();
  const TX = { maxWait: 10_000, timeout: 10_000 };
  const ROUNDS = 30;

  const rowOf = (id: string) =>
    prisma.appointment.findUniqueOrThrow({ where: { id } });

  const move = (id: string, local: string) =>
    rescheduling.reschedule(professionalId, id, {
      startAt: iso(local),
      durationMinutes: 30,
      notifyPatient: false,
    });

  const confirmedAt = async (local: string) =>
    (
      await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant(local),
        status: 'CONFIRMED',
      })
    ).id;

  /** 'ok', o código do DomainError, ou o erro cru (é o que viraria 500, ex.: 40P01). */
  const outcomeOf = (p: Promise<unknown>): Promise<string> =>
    p.then(
      () => 'ok',
      (e: unknown) => {
        if (e instanceof DomainError) return e.code;
        const text = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        const deadlock = /40P01|deadlock/i.test(text) ? ' [DEADLOCK]' : '';
        return `ERRO NÃO MAPEADO${deadlock} ${text.replace(/\s+/g, ' ').slice(-300)}`;
      },
    );

  /** Marca se a promessa já terminou, sem consumir o resultado. */
  const track = <T>(p: Promise<T>) => {
    const state = { settled: false };
    const done = () => {
      state.settled = true;
    };
    p.then(done, done);
    return state;
  };

  /** Polling de uma condição do banco; o teto só evita teste pendurado. */
  const until = async (cond: () => Promise<boolean>, label: string) => {
    for (let attempt = 0; attempt < 500; attempt++) {
      if (await cond()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`condição nunca observada: ${label}`);
  };

  /** Backends esperando exatamente o advisory lock da agenda desta profissional. */
  const scheduleLockWaiters = async (): Promise<number> => {
    const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_locks
      WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND ((classid::bigint << 32) | objid::bigint)
          = hashtextextended('schedule:' || ${professionalId}, 0)`;
    return n;
  };

  /** Backends deste banco esperando qualquer lock. */
  const lockWaiters = async (): Promise<number> => {
    const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    return n;
  };

  /** Abre uma transação, roda `take` (que pega um lock) e segura até `release()`. */
  const hold = async (
    take: (
      tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
    ) => Promise<unknown>,
  ) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let taken!: () => void;
    const isTaken = new Promise<void>((r) => (taken = r));
    const tx = prisma.$transaction(async (t) => {
      await take(t);
      taken();
      await gate;
    }, TX);
    await Promise.race([isTaken, tx]);
    return {
      release: async () => {
        release();
        await tx;
      },
    };
  };

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    rescheduling = ctx.app.get(RescheduleAppointmentService);
    config = ctx.app.get(ScheduleConfigService);
    booking = ctx.app.get(DirectBookingService);
  });

  beforeEach(async () => {
    ctx.clock.current = now;
    await truncateAll(prisma);
    ({ professionalId } = await seedProfessional(prisma));
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await ctx.app.close();
  });

  describe('[RN-33] a remarcação é serializada pelo lock da agenda', () => {
    it('[BUG 2026-12-03] enquanto outra transação segura o lock da agenda, a remarcação não conclui; conclui depois da liberação', async () => {
      // Dado: um CONFIRMED 09:00 e o lock da agenda tomado por outra transação
      const id = await confirmedAt('2026-11-09 09:00');
      const before = await rowOf(id);
      const holder = await hold((tx) => lockSchedule(tx, professionalId));
      let moving: Promise<string>;
      try {
        // Quando: remarcar para 15:00; observa até ela esperar o lock OU terminar
        moving = outcomeOf(move(id, '2026-11-09 15:00'));
        const state = track(moving);
        await until(
          async () => state.settled || (await scheduleLockWaiters()) === 1,
          'remarcação esperando o lock da agenda ou concluída',
        );
        // Então: está esperando o lock, não concluiu e nada mudou
        expect({
          concluiu: state.settled,
          esperandoLockDaAgenda: await scheduleLockWaiters(),
        }).toEqual({ concluiu: false, esperandoLockDaAgenda: 1 });
        expect(await rowOf(id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
      } finally {
        await holder.release();
      }
      // Então: liberado o lock, conclui
      expect(await moving).toBe('ok');
      expect((await rowOf(id)).startAt).toEqual(
        clinicInstant('2026-11-09 15:00'),
      );
      expect(await prisma.appointmentEvent.count()).toBe(1);
    });

    it('[BUG 2026-12-03] o lock da agenda vem antes do lock de linha: remarcação esperando a agenda não segura o agendamento', async () => {
      // Dado
      const id = await confirmedAt('2026-11-09 09:00');
      const holder = await hold((tx) => lockSchedule(tx, professionalId));
      let moving: Promise<string>;
      try {
        // Quando
        moving = outcomeOf(move(id, '2026-11-09 15:00'));
        const state = track(moving);
        await until(
          async () => state.settled || (await scheduleLockWaiters()) === 1,
          'remarcação esperando o lock da agenda ou concluída',
        );
        expect(state.settled).toBe(false);
        // Então: outra transação consegue travar a linha na hora (NOWAIT falharia com 55P03)
        const locked = await prisma.$transaction(
          (tx) =>
            tx.$queryRaw<{ id: string }[]>`
              SELECT "id" FROM "Appointment" WHERE "id" = ${id} FOR UPDATE NOWAIT`,
          TX,
        );
        expect(locked).toEqual([{ id }]);
      } finally {
        await holder.release();
      }
      expect(await moving).toBe('ok');
    });

    // Guarda ("NÃO mudam"): já verde antes da correção e tem de continuar verde.
    it('cancelar e editar contato não esperam o lock da agenda', async () => {
      // Dado
      const toCancel = await confirmedAt('2026-11-09 09:00');
      const toEdit = await confirmedAt('2026-11-09 10:00');
      const cancelling = ctx.app.get(CancelAppointmentService);
      const editing = ctx.app.get(EditAppointmentContactService);
      const holder = await hold((tx) => lockSchedule(tx, professionalId));
      try {
        // Quando
        const runs = [
          outcomeOf(
            cancelling.cancel(professionalId, toCancel, {
              notifyPatient: false,
            }),
          ),
          outcomeOf(
            editing.editContact(professionalId, toEdit, {
              contactName: 'Maria Souza',
            }),
          ),
        ];
        const states = runs.map(track);
        await until(
          async () =>
            states.every((s) => s.settled) || (await scheduleLockWaiters()) > 0,
          'cancelar/editar concluídos ou esperando o lock',
        );
        // Então
        expect(await scheduleLockWaiters()).toBe(0);
        expect(await Promise.all(runs)).toEqual(['ok', 'ok']);
      } finally {
        await holder.release();
      }
    });
  });

  describe('[RN-43] remarcação × bloqueio', () => {
    // Intercalação forçada que hoje fecha o ciclo: o bloqueio cancela X (13:30) e para em G
    // (14:00, travado pelo teste); a remarcação de Y (14:30) para 13:30 trava Y e passa a
    // esperar o bloqueio (constraint sobre X); liberado G, o bloqueio vai atrás de Y.
    it('[BUG 2026-12-03] remarcar Y para o horário de X no meio do bloqueio que cancela X, G e Y → sem 40P01: bloqueio grava, remarcação recebe INVALID_STATE', async () => {
      // Dado
      const x = await confirmedAt('2026-11-10 13:30');
      const g = await confirmedAt('2026-11-10 14:00');
      const y = await confirmedAt('2026-11-10 14:30');
      const holder = await hold(
        (tx) =>
          tx.$queryRaw`SELECT "id" FROM "Appointment" WHERE "id" = ${g} FOR UPDATE`,
      );
      let blocking: Promise<string>;
      let moving: Promise<string>;
      try {
        blocking = outcomeOf(
          config.createBlock(professionalId, {
            kind: 'PERIOD',
            startAt: iso('2026-11-10 13:30'),
            endAt: iso('2026-11-10 16:30'),
            affectedIds: [x, g, y],
            keepIds: [],
          }),
        );
        await until(
          async () => (await lockWaiters()) === 1,
          'bloqueio parado em G',
        );
        // Quando
        moving = outcomeOf(move(y, '2026-11-10 13:30'));
        const state = track(moving);
        await until(
          async () => state.settled || (await lockWaiters()) === 2,
          'remarcação esperando um lock ou concluída',
        );
      } finally {
        await holder.release();
      }
      // Então: só sucesso ou o 409 previsto
      expect({ bloqueio: await blocking, remarcacao: await moving }).toEqual({
        bloqueio: 'ok',
        remarcacao: 'INVALID_STATE',
      });
      expect(await prisma.scheduleBlock.count()).toBe(1);
      for (const id of [x, g, y]) {
        expect((await rowOf(id)).status).toBe('CANCELLED');
      }
      expect((await rowOf(y)).startAt).toEqual(
        clinicInstant('2026-11-10 14:30'),
      );
      const audit = await prisma.appointmentEvent.findMany();
      expect(audit.map((e) => e.type)).toEqual([
        'CANCELLED',
        'CANCELLED',
        'CANCELLED',
      ]);
    });
  });

  // Corridas livres (sem forçar a intercalação): várias rodadas; para na primeira inválida.
  describe('[RN-33] corridas sobre intervalos sobrepostos', () => {
    const reset = async () => {
      await prisma.appointment.deleteMany();
      await prisma.patient.deleteMany();
    };

    it(`[BUG 2026-12-03] remarcação × marcação direta no mesmo horário (${ROUNDS} rodadas) → uma grava, a outra APPOINTMENT_OVERLAP`, async () => {
      for (let round = 0; round < ROUNDS; round++) {
        // Dado
        await reset();
        const a = await confirmedAt('2026-11-09 09:00');
        // Quando
        const [moved, booked] = await Promise.all([
          outcomeOf(move(a, '2026-11-09 15:00')),
          outcomeOf(
            booking.create(professionalId, {
              startAt: iso('2026-11-09 15:00'),
              durationMinutes: 30,
              name: 'Bia',
              phone: '31988887777',
              idempotencyKey: randomUUID(),
              notifyPatient: false,
            }),
          ),
        ]);
        // Então
        expect({ round, results: [moved, booked].sort() }).toEqual({
          round,
          results: ['APPOINTMENT_OVERLAP', 'ok'],
        });
        expect(
          await prisma.appointment.count({
            where: { startAt: clinicInstant('2026-11-09 15:00') },
          }),
        ).toBe(1);
        expect(await prisma.appointment.count()).toBe(moved === 'ok' ? 1 : 2);
        expect(await prisma.appointmentEvent.count()).toBe(1);
      }
    }, 90_000);

    it(`[BUG 2026-12-03] duas remarcações de agendamentos diferentes para o mesmo horário (${ROUNDS} rodadas) → uma grava, a outra APPOINTMENT_OVERLAP`, async () => {
      for (let round = 0; round < ROUNDS; round++) {
        // Dado
        await reset();
        const a = await confirmedAt('2026-11-09 09:00');
        const b = await confirmedAt('2026-11-09 10:00');
        // Quando
        const results = await Promise.all([
          outcomeOf(move(a, '2026-11-09 15:00')),
          outcomeOf(move(b, '2026-11-09 15:00')),
        ]);
        // Então
        expect({ round, results: [...results].sort() }).toEqual({
          round,
          results: ['APPOINTMENT_OVERLAP', 'ok'],
        });
        expect(
          await prisma.appointment.count({
            where: { startAt: clinicInstant('2026-11-09 15:00') },
          }),
        ).toBe(1);
        expect(await prisma.appointmentEvent.count()).toBe(1);
      }
    }, 90_000);

    it(`[BUG 2026-12-03] troca cruzada A↔B em paralelo (${ROUNDS} rodadas) → as duas APPOINTMENT_OVERLAP, nada muda`, async () => {
      for (let round = 0; round < ROUNDS; round++) {
        // Dado
        await reset();
        const a = await confirmedAt('2026-11-09 09:00');
        const b = await confirmedAt('2026-11-09 15:00');
        const before = [await rowOf(a), await rowOf(b)];
        // Quando
        const results = await Promise.all([
          outcomeOf(move(a, '2026-11-09 15:00')),
          outcomeOf(move(b, '2026-11-09 09:00')),
        ]);
        // Então
        expect({ round, results }).toEqual({
          round,
          results: ['APPOINTMENT_OVERLAP', 'APPOINTMENT_OVERLAP'],
        });
        expect([await rowOf(a), await rowOf(b)]).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
      }
    }, 90_000);
  });
});
