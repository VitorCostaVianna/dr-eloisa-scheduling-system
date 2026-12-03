import { PrismaService } from '../../../src/prisma/prisma.service';
import { CancelAppointmentService } from '../../../src/scheduling/application/cancel-appointment.service';
import { EditAppointmentContactService } from '../../../src/scheduling/application/edit-appointment-contact.service';
import { RescheduleAppointmentService } from '../../../src/scheduling/application/reschedule-appointment.service';
import { AppointmentRepository } from '../../../src/scheduling/infra/appointment.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { makeAppointment, seedProfessional } from '../../support/factories';

// Dívida pré-fatia 3, item 2: AppointmentEvent."seq" (bigint autoincrement, única) é a
// coluna de ordenação da trilha. "agora" = segunda 09/11 08:00.
describe('Ordem do histórico (AppointmentEvent.seq) — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let rescheduling: RescheduleAppointmentService;
  let professionalId: string;

  const now = clinicInstant('2026-11-09 08:00');
  const iso = (local: string) => clinicInstant(local).toISOString();

  const move = (id: string, local: string) =>
    rescheduling.reschedule(professionalId, id, {
      startAt: iso(local),
      durationMinutes: 30,
      notifyPatient: false,
    });

  const makeConfirmed = async () =>
    (
      await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
        contactName: 'Maria',
      })
    ).id;

  /** Falha como asserção (e não como erro de SQL) enquanto a coluna não existir. */
  const expectSeqColumn = async () => {
    const columns = await prisma.$queryRaw<
      { data_type: string; is_nullable: string }[]
    >`
      SELECT data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'AppointmentEvent'
        AND column_name = 'seq'`;
    expect(columns).toEqual([{ data_type: 'bigint', is_nullable: 'NO' }]);
  };

  const trailBySeq = (appointmentId: string) =>
    prisma.$queryRaw<
      {
        id: string;
        seq: bigint;
        type: string;
        fromStartAt: Date | null;
        toStartAt: Date | null;
      }[]
    >`
      SELECT "id", "seq", "type"::text AS "type", "fromStartAt", "toStartAt"
      FROM "AppointmentEvent" WHERE "appointmentId" = ${appointmentId}
      ORDER BY "seq"`;

  const strictlyIncreasing = (seqs: bigint[]) =>
    seqs.every((s, i) => i === 0 || s > seqs[i - 1]);

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    rescheduling = ctx.app.get(RescheduleAppointmentService);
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

  describe('[RN-31] trilha ordenada pela ordem de aplicação', () => {
    it('[BUG 2026-12-03] coluna seq: bigint, obrigatória, gerada pelo banco e com índice único próprio', async () => {
      await expectSeqColumn();
      const [{ column_default }] = await prisma.$queryRaw<
        { column_default: string | null }[]
      >`
        SELECT column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'AppointmentEvent'
          AND column_name = 'seq'`;
      expect(column_default).toMatch(/^nextval\(/);
      const unique = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
        WHERE i.indrelid = '"AppointmentEvent"'::regclass
          AND i.indisunique AND i.indnkeyatts = 1 AND a.attname = 'seq'`;
      expect(unique).toEqual([{ n: 1 }]);
    });

    it('[BUG 2026-12-03] transação iniciada antes e commitada depois, com createdAt invertido → ordem por seq = RESCHEDULED, CANCELLED', async () => {
      await expectSeqColumn();
      // Dado: uma transação de cancelamento já aberta, parada antes de aplicar
      const id = await makeConfirmed();
      const repo = ctx.app.get(AppointmentRepository);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let started!: () => void;
      const isStarted = new Promise<void>((r) => (started = r));
      const early = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT now()`;
          started();
          await gate;
          return repo.transition(tx, {
            professionalId,
            id,
            from: ['CONFIRMED'],
            data: { status: 'CANCELLED', cancelledBy: 'DENTIST' },
            event: {
              type: 'CANCELLED',
              actor: 'DENTIST',
              toStatus: 'CANCELLED',
            },
          });
        },
        { timeout: 10_000, maxWait: 10_000 },
      );
      try {
        await Promise.race([isStarted, early]);
        // Quando: a remarcação começa depois, aplica e commita primeiro
        await move(id, '2026-11-09 15:00');
      } finally {
        release();
      }
      expect(await early).toMatchObject({ ok: true });
      // E o createdAt é forçado a sugerir a ordem inversa
      await prisma.appointmentEvent.updateMany({
        where: { appointmentId: id, type: 'CANCELLED' },
        data: { createdAt: clinicInstant('2026-11-09 07:00') },
      });
      await prisma.appointmentEvent.updateMany({
        where: { appointmentId: id, type: 'RESCHEDULED' },
        data: { createdAt: clinicInstant('2026-11-09 07:30') },
      });
      const byCreatedAt = await prisma.appointmentEvent.findMany({
        where: { appointmentId: id },
        orderBy: { createdAt: 'asc' },
      });
      expect(byCreatedAt.map((e) => e.type)).toEqual([
        'CANCELLED',
        'RESCHEDULED',
      ]);
      // Então
      const trail = await trailBySeq(id);
      expect(trail.map((e) => e.type)).toEqual(['RESCHEDULED', 'CANCELLED']);
      expect(strictlyIncreasing(trail.map((e) => e.seq))).toBe(true);
    });

    it('[BUG 2026-12-03] remarcar, remarcar, editar contato e cancelar com o mesmo createdAt → ordem por seq = ordem aplicada', async () => {
      await expectSeqColumn();
      // Dado
      const id = await makeConfirmed();
      // Quando
      await move(id, '2026-11-09 15:00');
      await move(id, '2026-11-09 16:00');
      await ctx.app
        .get(EditAppointmentContactService)
        .editContact(professionalId, id, { contactName: 'Maria Souza' });
      await ctx.app
        .get(CancelAppointmentService)
        .cancel(professionalId, id, { notifyPatient: false });
      await prisma.appointmentEvent.updateMany({
        where: { appointmentId: id },
        data: { createdAt: now },
      });
      // Então
      const trail = await trailBySeq(id);
      expect(trail.map((e) => [e.type, e.toStartAt])).toEqual([
        ['RESCHEDULED', clinicInstant('2026-11-09 15:00')],
        ['RESCHEDULED', clinicInstant('2026-11-09 16:00')],
        ['CONTACT_UPDATED', null],
        ['CANCELLED', null],
      ]);
      expect(strictlyIncreasing(trail.map((e) => e.seq))).toBe(true);
    });

    it('[BUG 2026-12-03] cinco remarcações concorrentes do mesmo agendamento → por seq a trilha é encadeada e termina no estado gravado', async () => {
      await expectSeqColumn();
      // Dado
      const id = await makeConfirmed();
      // Quando
      await Promise.all(
        ['11:00', '12:00', '13:00', '14:00', '15:00'].map((t) =>
          move(id, `2026-11-09 ${t}`),
        ),
      );
      // Então
      const trail = await trailBySeq(id);
      expect(trail).toHaveLength(5);
      expect(trail[0].fromStartAt).toEqual(clinicInstant('2026-11-09 09:00'));
      for (let i = 1; i < trail.length; i++) {
        expect(trail[i].fromStartAt).toEqual(trail[i - 1].toStartAt);
      }
      const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
      expect(trail[4].toStartAt).toEqual(row.startAt);
    });
  });
});
