import { randomUUID } from 'node:crypto';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { ApprovalDeadlineSweeper } from '../../../src/scheduling/application/approval-deadline.sweeper';
import { ApproveAppointmentService } from '../../../src/scheduling/application/approve-appointment.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { AppointmentRepository } from '../../../src/scheduling/infra/appointment.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import { makeAppointment, seedProfessional } from '../../support/factories';

// Corridas da aprovação contra o job REAL do prazo (I1 da revisão final da fatia 3).
// CA-3.14: pedido criado sábado 07/11 10:00 para segunda 09/11 08:00; prazo domingo 08:00.
// A aprovação vê 07:59 e o job roda com 08:00: os dois acham que podem agir.
describe('Corridas da aprovação — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let approving: ApproveAppointmentService;
  let sweeper: ApprovalDeadlineSweeper;
  let repository: AppointmentRepository;
  let professionalId: string;
  let id: string;
  let captured: ReturnType<typeof captureEvents>;

  const approvalNow = clinicInstant('2026-11-08 07:59');
  const jobNow = clinicInstant('2026-11-08 08:00');

  const approve = async () => approving.approve(professionalId, id, {});
  const sweep = async () => sweeper.run(jobNow);

  const codeOf = (r: PromiseSettledResult<unknown>) => {
    if (r.status === 'fulfilled') return 'OK';
    const reason: unknown = r.reason;
    return reason instanceof DomainError ? reason.code : String(reason);
  };

  /** Estado observável depois da corrida. */
  const outcome = async () => ({
    status: (await prisma.appointment.findUniqueOrThrow({ where: { id } }))
      .status,
    audit: (
      await prisma.appointmentEvent.findMany({ where: { appointmentId: id } })
    ).map((e) => e.type),
    events: captured.list().map((e) => e.name),
  });
  const APPROVED = {
    status: 'CONFIRMED',
    audit: ['CONFIRMED'],
    events: [AppointmentEvents.Confirmed],
  };
  const TIMED_OUT = {
    status: 'CANCELLED',
    audit: ['CANCELLED'],
    events: [AppointmentEvents.Cancelled],
  };

  const lockWaiters = async (): Promise<number> => {
    const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    return n;
  };

  /**
   * Segura a linha do pedido, enfileira `first` e depois `second` atrás do lock (cada um
   * comprovadamente parado) e solta: a ordem de chegada fica determinada.
   */
  const queued = async <A, B>(
    first: () => Promise<A>,
    second: () => Promise<B>,
  ): Promise<[PromiseSettledResult<A>, PromiseSettledResult<B>]> => {
    let settled = 0;
    const track = <T>(p: Promise<T>) => {
      const done = () => {
        settled++;
      };
      p.then(done, done);
      return p;
    };
    const waitFor = async (n: number) => {
      for (let attempt = 0; attempt < 500; attempt++) {
        if ((await lockWaiters()) === n) return;
        if (settled > 0) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`nunca houve ${n} transações esperando lock`);
    };
    let both!: Promise<[PromiseSettledResult<A>, PromiseSettledResult<B>]>;
    await prisma.$transaction(
      async (tx) => {
        await repository.lockById(tx, professionalId, id);
        const a = track(first());
        await waitFor(1);
        const b = track(second());
        both = Promise.allSettled([a, b]);
        await waitFor(2);
      },
      { timeout: 15_000 },
    );
    return both;
  };

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(approvalNow) });
    prisma = ctx.prisma;
    approving = ctx.app.get(ApproveAppointmentService);
    sweeper = ctx.app.get(ApprovalDeadlineSweeper);
    repository = ctx.app.get(AppointmentRepository);
  });

  beforeEach(async () => {
    ctx.clock.current = approvalNow;
    await truncateAll(prisma);
    ({ professionalId } = await seedProfessional(prisma));
    ({ id } = await makeAppointment(prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-09 08:00'),
      createdAt: clinicInstant('2026-11-07 10:00'),
      status: 'PENDING',
      source: 'PUBLIC',
      contactName: 'Maria',
      contactEmail: 'maria@x.com',
      cancellationToken: randomUUID().padEnd(43, 'p'),
    }));
    captured = captureEvents(ctx.app);
  });

  afterEach(() => captured.restore());

  afterAll(async () => {
    await truncateAll(prisma);
    await ctx.app.close();
  });

  describe('[RN-26] aprovar × ApprovalDeadlineSweeper.run', () => {
    it('[CA-3.14] simultâneos: um vence, um único AppointmentEvent e um único evento', async () => {
      const [approval, job] = await Promise.allSettled([approve(), sweep()]);
      const after = await outcome();
      const approved = after.status === 'CONFIRMED';
      expect(after).toEqual(approved ? APPROVED : TIMED_OUT);
      expect(codeOf(approval)).toBe(approved ? 'OK' : 'INVALID_STATE');
      expect(job).toEqual({
        status: 'fulfilled',
        value: { cancelled: approved ? 0 : 1, expired: 0, failed: 0 },
      });
    });

    it('[CA-3.14] aprovação na frente: CONFIRMED e o job não cancela nada', async () => {
      const [approval, job] = await queued(approve, sweep);
      expect(codeOf(approval)).toBe('OK');
      expect(job).toEqual({
        status: 'fulfilled',
        value: { cancelled: 0, expired: 0, failed: 0 },
      });
      expect(await outcome()).toEqual(APPROVED);
    }, 30_000);

    it('[CA-3.14] job na frente: CANCELLED e a aprovação recebe INVALID_STATE', async () => {
      const [job, approval] = await queued(sweep, approve);
      expect(job).toEqual({
        status: 'fulfilled',
        value: { cancelled: 1, expired: 0, failed: 0 },
      });
      expect(codeOf(approval)).toBe('INVALID_STATE');
      expect(await outcome()).toEqual(TIMED_OUT);
    }, 30_000);
  });

  describe('[RN-20] aprovar × aprovar', () => {
    it('simultâneos: um aprova, o outro INVALID_STATE, um único CONFIRMED', async () => {
      const results = await Promise.allSettled([approve(), approve()]);
      expect(results.map(codeOf).sort()).toEqual(['INVALID_STATE', 'OK']);
      expect(await outcome()).toEqual(APPROVED);
    });

    it('as duas já em curso antes de qualquer commit: a segunda INVALID_STATE', async () => {
      const [first, second] = await queued(approve, approve);
      expect([codeOf(first), codeOf(second)]).toEqual(['OK', 'INVALID_STATE']);
      expect(await outcome()).toEqual(APPROVED);
    }, 30_000);
  });
});
