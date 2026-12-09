import { EventEmitter2 } from '@nestjs/event-emitter';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { ApprovalDeadlineSweeper } from '../../../src/scheduling/application/approval-deadline.sweeper';
import { ApproveAppointmentService } from '../../../src/scheduling/application/approve-appointment.service';
import { AvailabilityService } from '../../../src/scheduling/application/availability.service';
import { EditAppointmentContactService } from '../../../src/scheduling/application/edit-appointment-contact.service';
import { RejectAppointmentService } from '../../../src/scheduling/application/reject-appointment.service';
import { ScheduleConfigService } from '../../../src/scheduling/application/schedule-config.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { AppointmentRepository } from '../../../src/scheduling/infra/appointment.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makeAppointmentEvent,
  seedProfessional,
} from '../../support/factories';

// Job de prazo (T6, T8) contra o Postgres de teste. Semana de referência: pedidos para
// segunda 09/11 08:00; sábado = 07/11, domingo = 08/11.
describe('Job do prazo de aprovação — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let sweeper: ApprovalDeadlineSweeper;
  let approving: ApproveAppointmentService;
  let rejecting: RejectAppointmentService;
  let editing: EditAppointmentContactService;
  let config: ScheduleConfigService;
  let availability: AvailabilityService;
  let repository: AppointmentRepository;
  let professionalId: string;

  const now = clinicInstant('2026-11-07 12:00');
  const START = '2026-11-09 08:00';
  const NOTHING = { cancelled: 0, expired: 0, failed: 0 };

  /** `async` para o throw síncrono do esqueleto virar rejeição. */
  const run = async (local: string | Date) => {
    const at = typeof local === 'string' ? clinicInstant(local) : local;
    ctx.clock.current = at;
    return sweeper.run(at);
  };
  const failureOf = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => null,
      (e: unknown) => e,
    );
  const rowOf = (id: string) =>
    prisma.appointment.findUniqueOrThrow({ where: { id } });
  const auditOf = (id: string) =>
    prisma.appointmentEvent.findMany({
      where: { appointmentId: id },
      orderBy: { seq: 'asc' },
    });

  let captured: ReturnType<typeof captureEvents> | null = null;
  const capture = () => (captured = captureEvents(ctx.app));

  const makePending = (
    p: { createdAt: string; startAt?: string } & Partial<
      Pick<
        Parameters<typeof makeAppointment>[1],
        'contactName' | 'contactEmail'
      >
    >,
  ) =>
    makeAppointment(prisma, {
      professionalId,
      startAt: clinicInstant(p.startAt ?? START),
      createdAt: clinicInstant(p.createdAt),
      status: 'PENDING',
      source: 'PUBLIC',
      contactName: p.contactName ?? 'Maria',
      contactEmail:
        p.contactEmail === undefined ? 'maria@x.com' : p.contactEmail,
    });
  /** CA-3.13: sábado 07/11 10:00 → segunda 09/11 08:00 (46h antes). */
  const makeCa313 = () => makePending({ createdAt: '2026-11-07 10:00' });
  /** CA-3.15: domingo 08/11 09:00 → segunda 09/11 08:00 (23h antes). */
  const makeCa315 = () => makePending({ createdAt: '2026-11-08 09:00' });

  const expectTimedOut = async (id: string, at: Date) => {
    expect(await rowOf(id)).toMatchObject({
      status: 'CANCELLED',
      cancelledBy: 'SYSTEM',
      cancelReason: 'APPROVAL_TIMEOUT',
      cancelledAt: at,
      closedAt: at,
    });
    const audit = await auditOf(id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      type: 'CANCELLED',
      actor: 'SYSTEM',
      fromStatus: 'PENDING',
      toStatus: 'CANCELLED',
    });
    return audit[0];
  };
  const expectExpired = async (id: string, at: Date) => {
    expect(await rowOf(id)).toMatchObject({
      status: 'EXPIRED',
      cancelledBy: null,
      cancelReason: null,
      cancelledAt: null,
      closedAt: at,
    });
    const audit = await auditOf(id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      type: 'EXPIRED',
      actor: 'SYSTEM',
      fromStatus: 'PENDING',
      toStatus: 'EXPIRED',
    });
    return audit[0];
  };
  const expectUntouched = async (
    id: string,
    before: Awaited<ReturnType<typeof rowOf>>,
  ) => {
    expect(await rowOf(id)).toEqual(before);
    expect(await auditOf(id)).toEqual([]);
  };

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    sweeper = ctx.app.get(ApprovalDeadlineSweeper);
    approving = ctx.app.get(ApproveAppointmentService);
    rejecting = ctx.app.get(RejectAppointmentService);
    editing = ctx.app.get(EditAppointmentContactService);
    config = ctx.app.get(ScheduleConfigService);
    availability = ctx.app.get(AvailabilityService);
    repository = ctx.app.get(AppointmentRepository);
  });

  beforeEach(async () => {
    ctx.clock.current = now;
    await truncateAll(prisma);
    ({ professionalId } = await seedProfessional(prisma));
  });

  afterEach(() => {
    captured?.restore();
    captured = null;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await ctx.app.close();
  });

  describe('[RN-23] cancelamento automático das 24h', () => {
    // CA-3.13: Dado pedido criado sábado 07/11 10:00 para segunda 09/11 08:00 (46h antes) e
    // ainda pendente, quando o job roda em domingo 08/11 ≥ 08:00, então CANCELLED,
    // cancelledBy = SYSTEM, cancelReason = APPROVAL_TIMEOUT. Rodando antes das 08:00 do
    // domingo, nada muda.
    it('[CA-3.13] antes de domingo 08:00 nada muda, nem 1 ms antes', async () => {
      const a = await makeCa313();
      const before = await rowOf(a.id);
      const events = capture();
      expect(await run('2026-11-08 07:59')).toEqual(NOTHING);
      expect(
        await run(new Date(clinicInstant('2026-11-08 08:00').getTime() - 1)),
      ).toEqual(NOTHING);
      await expectUntouched(a.id, before);
      expect(events.list()).toEqual([]);
    });

    it.each(['2026-11-08 08:00', '2026-11-08 08:05', '2026-11-08 23:00'])(
      '[CA-3.13] job em %s → CANCELLED por SYSTEM + APPROVAL_TIMEOUT, um AppointmentEvent, um appointment.cancelled',
      async (local) => {
        const a = await makeCa313();
        const at = clinicInstant(local);
        const events = capture();
        expect(await run(local)).toEqual({
          cancelled: 1,
          expired: 0,
          failed: 0,
        });
        const audit = await expectTimedOut(a.id, at);
        expect(events.list()).toEqual([
          {
            name: AppointmentEvents.Cancelled,
            payload: {
              appointmentId: a.id,
              auditEventId: audit.id,
              occurredAt: at.toISOString(),
              actor: 'SYSTEM',
              reason: 'APPROVAL_TIMEOUT',
              previousStatus: 'PENDING',
              notifyPatient: true,
            },
          },
        ]);
      },
    );

    it('[CA-3.13] o horário é liberado: 09/11 08:00 volta à disponibilidade pública', async () => {
      await makeCa313();
      const offered = async () => {
        const res = await availability.getPublicAvailability({
          from: '2026-11-09',
          to: '2026-11-09',
        });
        return res.days[0].starts.includes(clinicInstant(START).toISOString());
      };
      ctx.clock.current = clinicInstant('2026-11-08 08:00');
      expect(await offered()).toBe(false);
      await run('2026-11-08 08:00');
      expect(await offered()).toBe(true);
    });

    it('rodar de novo depois não muda nada nem conta de novo', async () => {
      const a = await makeCa313();
      await run('2026-11-08 08:00');
      const row = await rowOf(a.id);
      const events = capture();
      expect(await run('2026-11-08 08:05')).toEqual(NOTHING);
      expect(await rowOf(a.id)).toEqual(row);
      expect(await auditOf(a.id)).toHaveLength(1);
      expect(events.list()).toEqual([]);
    });

    it('só PENDING muda: os demais status com início dentro das 24h ficam intactos', async () => {
      const statuses = [
        'CONFIRMED',
        'COMPLETED',
        'NO_SHOW',
        'CANCELLED',
        'REJECTED',
        'EXPIRED',
      ] as const;
      for (const [i, status] of statuses.entries()) {
        await makeAppointment(prisma, {
          professionalId,
          startAt: clinicInstant(
            `2026-11-09 ${String(8 + i).padStart(2, '0')}:00`,
          ),
          createdAt: clinicInstant('2026-11-02 07:00'),
          status,
        });
      }
      const before = await prisma.appointment.findMany({
        orderBy: { startAt: 'asc' },
      });
      expect(await run('2026-11-09 18:00')).toEqual(NOTHING);
      expect(
        await prisma.appointment.findMany({ orderBy: { startAt: 'asc' } }),
      ).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    it('o evento de domínio sai depois do commit: o ouvinte já lê o status novo', async () => {
      const a = await makeCa313();
      await makePending({
        startAt: '2026-11-08 09:30',
        createdAt: '2026-11-08 08:00',
      });
      const seen: string[] = [];
      // emitAsync espera a promessa do ouvinte.
      const listener = (p: { appointmentId: string }): void =>
        rowOf(p.appointmentId).then((row) => {
          seen.push(row.status);
        }) as unknown as void;
      const emitter = ctx.app.get(EventEmitter2);
      emitter.on(AppointmentEvents.Cancelled, listener);
      emitter.on(AppointmentEvents.Expired, listener);
      try {
        await run('2026-11-08 09:30');
      } finally {
        emitter.off(AppointmentEvents.Cancelled, listener);
        emitter.off(AppointmentEvents.Expired, listener);
      }
      expect(seen.sort()).toEqual(['CANCELLED', 'EXPIRED']);
      expect((await rowOf(a.id)).status).toBe('CANCELLED');
    });

    it('trilha ordenada por seq: REQUESTED, depois CANCELLED, mesmo com createdAt invertido', async () => {
      const a = await makeCa313();
      await makeAppointmentEvent(prisma, { appointmentId: a.id });
      await run('2026-11-08 08:00');
      await prisma.appointmentEvent.updateMany({
        where: { appointmentId: a.id, type: 'CANCELLED' },
        data: { createdAt: clinicInstant('2026-11-01 00:00') },
      });
      const trail = await auditOf(a.id);
      expect(trail.map((e) => e.type)).toEqual(['REQUESTED', 'CANCELLED']);
      expect(trail[1].seq > trail[0].seq).toBe(true);
    });
  });

  describe('[RN-26] aprovação e demais ações antes do job', () => {
    // CA-3.14: Dado o mesmo pedido, quando a dentista tenta aprovar domingo 08/11 08:01 e o
    // job ainda não rodou, então 409 "pedido expirou" (RN-26) e, depois do job, o pedido
    // está CANCELLED.
    it('[CA-3.14] aprovar 08:01 → APPROVAL_EXPIRED; depois do job, CANCELLED/APPROVAL_TIMEOUT', async () => {
      const a = await makeCa313();
      ctx.clock.current = clinicInstant('2026-11-08 08:01');
      const error = await failureOf(
        (async () => approving.approve(professionalId, a.id, {}))(),
      );
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe('APPROVAL_EXPIRED');
      expect((await rowOf(a.id)).status).toBe('PENDING');
      expect(await auditOf(a.id)).toEqual([]);
      expect(await run('2026-11-08 08:05')).toEqual({
        cancelled: 1,
        expired: 0,
        failed: 0,
      });
      await expectTimedOut(a.id, clinicInstant('2026-11-08 08:05'));
    });

    // CA-3.34: Dado um PENDING criado com mais de 24h de antecedência, "agora" ≥ startAt −
    // 24h e o job ainda sem rodar, quando a dentista recusa ou edita o contato, então 409
    // APPROVAL_EXPIRED e nada muda; [...] o pedido continua PENDING até o job cancelá-lo com
    // APPROVAL_TIMEOUT.
    it.each<[string, (id: string) => Promise<unknown>]>([
      [
        'recusar',
        async (id) =>
          rejecting.reject(professionalId, id, { rejectionMessage: 'x' }),
      ],
      [
        'editar contato',
        async (id) =>
          editing.editContact(professionalId, id, {
            contactEmail: 'novo@x.com',
          }),
      ],
    ])(
      '[CA-3.34] %s depois do prazo é recusado; depois do job, CANCELLED/APPROVAL_TIMEOUT',
      async (_label, act) => {
        const a = await makeCa313();
        ctx.clock.current = clinicInstant('2026-11-08 08:00');
        const error = await failureOf(act(a.id));
        expect((error as DomainError).code).toBe('APPROVAL_EXPIRED');
        expect(await auditOf(a.id)).toEqual([]);
        await run('2026-11-08 08:05');
        await expectTimedOut(a.id, clinicInstant('2026-11-08 08:05'));
      },
    );

    // CA-3.34: [...] quando ela cria um bloqueio sobre ele, então a prévia não o lista, o
    // bloqueio é criado e o pedido continua PENDING até o job cancelá-lo com
    // APPROVAL_TIMEOUT.
    it('[CA-3.34] bloqueio sobre o vencido: prévia vazia, pedido segue PENDING até o job', async () => {
      const a = await makeCa313();
      ctx.clock.current = clinicInstant('2026-11-08 08:00');
      const block = {
        kind: 'PERIOD' as const,
        startAt: clinicInstant('2026-11-09 08:00').toISOString(),
        endAt: clinicInstant('2026-11-09 11:00').toISOString(),
      };
      expect(
        (await config.previewBlock(professionalId, block)).affected,
      ).toEqual([]);
      await config.createBlock(professionalId, block);
      expect(await prisma.scheduleBlock.count()).toBe(1);
      expect((await rowOf(a.id)).status).toBe('PENDING');
      expect(await run('2026-11-08 08:05')).toEqual({
        cancelled: 1,
        expired: 0,
        failed: 0,
      });
      await expectTimedOut(a.id, clinicInstant('2026-11-08 08:05'));
    });
  });

  describe('[RN-24] pedido em cima da hora', () => {
    // CA-3.15: Dado pedido criado domingo 08/11 09:00 para segunda 09/11 08:00 (23h antes),
    // então o job das 24h nunca o cancela; ela pode aprovar até 07:59:59 de segunda; se
    // continuar pendente, o job o marca EXPIRED a partir das 08:00 de segunda.
    it('[CA-3.15] o job nunca o cancela antes do início', async () => {
      const a = await makeCa315();
      const before = await rowOf(a.id);
      const events = capture();
      for (const at of [
        clinicInstant('2026-11-08 09:00'),
        clinicInstant('2026-11-08 20:00'),
        new Date(clinicInstant(START).getTime() - 1000),
        new Date(clinicInstant(START).getTime() - 1),
      ]) {
        expect(await run(at)).toEqual(NOTHING);
      }
      await expectUntouched(a.id, before);
      expect(events.list()).toEqual([]);
    });

    it('[CA-3.15] depois de rodadas do job, ela ainda aprova às 07:59:59 de segunda', async () => {
      const a = await makeCa315();
      const at = new Date(clinicInstant(START).getTime() - 1000);
      expect(await run(at)).toEqual(NOTHING);
      await approving.approve(professionalId, a.id, {});
      expect((await rowOf(a.id)).status).toBe('CONFIRMED');
      expect(await run(START)).toEqual(NOTHING);
      expect((await rowOf(a.id)).status).toBe('CONFIRMED');
    });

    it.each([START, '2026-11-09 08:05'])(
      '[CA-3.15] ainda pendente, job em %s → EXPIRED, um AppointmentEvent, um appointment.expired',
      async (local) => {
        const a = await makeCa315();
        const at = clinicInstant(local);
        const events = capture();
        expect(await run(local)).toEqual({
          cancelled: 0,
          expired: 1,
          failed: 0,
        });
        const audit = await expectExpired(a.id, at);
        expect(events.list()).toEqual([
          {
            name: AppointmentEvents.Expired,
            payload: {
              appointmentId: a.id,
              auditEventId: audit.id,
              occurredAt: at.toISOString(),
              actor: 'SYSTEM',
            },
          },
        ]);
      },
    );

    // CA-3.16: Dado pedido criado exatamente 24h antes do início, então ele segue a regra do
    // pedido em cima da hora (RN-24) e não é cancelado automaticamente.
    it('[CA-3.16] criado exatamente 24h antes: nunca cancelado; EXPIRED só a partir do início', async () => {
      const a = await makePending({ createdAt: '2026-11-08 08:00' });
      const before = await rowOf(a.id);
      for (const at of [
        clinicInstant('2026-11-08 08:00'),
        clinicInstant('2026-11-08 12:00'),
        new Date(clinicInstant(START).getTime() - 1),
      ]) {
        expect(await run(at)).toEqual(NOTHING);
      }
      await expectUntouched(a.id, before);
      expect(await run(START)).toEqual({ cancelled: 0, expired: 1, failed: 0 });
      await expectExpired(a.id, clinicInstant(START));
    });

    it('[CA-3.16] contraste: criado 1 ms antes das 24h → cancelado pelo prazo', async () => {
      const a = await makePending({ createdAt: '2026-11-08 07:00' });
      await prisma.appointment.update({
        where: { id: a.id },
        data: {
          createdAt: new Date(clinicInstant('2026-11-08 08:00').getTime() - 1),
        },
      });
      expect(await run('2026-11-08 08:00')).toEqual({
        cancelled: 1,
        expired: 0,
        failed: 0,
      });
      await expectTimedOut(a.id, clinicInstant('2026-11-08 08:00'));
    });
  });

  describe('[RN-25] desfecho pela regra que venceu primeiro', () => {
    // CA-3.32: Dado o pedido da CA-3.13 (46h antes) ainda PENDING e o job sem rodar desde
    // sábado, quando o job roda segunda 09/11 08:30 (depois do início), então
    // CANCELLED/APPROVAL_TIMEOUT, não EXPIRED. Dado o pedido da CA-3.15 (23h antes) na mesma
    // situação, então EXPIRED.
    it('[CA-3.32] job parado até segunda 08:30: o de 46h é cancelado, o de 23h expira', async () => {
      const early = await makeCa313();
      // Os dois cenários têm o mesmo início: o segundo só cabe depois que o primeiro libera.
      const at = clinicInstant('2026-11-09 08:30');
      expect(await run(at)).toEqual({ cancelled: 1, expired: 0, failed: 0 });
      await expectTimedOut(early.id, at);

      const late = await makeCa315();
      expect(await run(at)).toEqual({ cancelled: 0, expired: 1, failed: 0 });
      await expectExpired(late.id, at);
    });
  });

  /** 3 pedidos fora do prazo de 24h e 2 em cima da hora já iniciados em 09/11 08:00. */
  const makeBatch = async () => {
    const timeout: string[] = [];
    for (const startAt of [
      '2026-11-09 08:00',
      '2026-11-09 09:00',
      '2026-11-09 10:00',
    ]) {
      timeout.push(
        (await makePending({ createdAt: '2026-11-06 07:00', startAt })).id,
      );
    }
    const expired: string[] = [];
    for (const startAt of ['2026-11-09 07:00', '2026-11-09 07:30']) {
      expired.push(
        (await makePending({ createdAt: '2026-11-09 06:00', startAt })).id,
      );
    }
    return { timeout, expired, all: [...timeout, ...expired] };
  };

  const expectBatchDoneOnce = async (
    batch: Awaited<ReturnType<typeof makeBatch>>,
    results: Awaited<ReturnType<typeof run>>[],
    events: ReturnType<typeof captureEvents>,
  ) => {
    const sum = (key: 'cancelled' | 'expired' | 'failed') =>
      results.reduce((total, r) => total + r[key], 0);
    expect({
      cancelled: sum('cancelled'),
      expired: sum('expired'),
      failed: sum('failed'),
    }).toEqual({ cancelled: 3, expired: 2, failed: 0 });
    const at = clinicInstant(START);
    for (const id of batch.timeout) await expectTimedOut(id, at);
    for (const id of batch.expired) await expectExpired(id, at);
    expect(await prisma.appointmentEvent.count()).toBe(5);
    expect(
      events
        .list()
        .map(
          (e) =>
            `${e.name} ${(e.payload as { appointmentId: string }).appointmentId}`,
        )
        .sort(),
    ).toEqual(
      [
        ...batch.timeout.map((id) => `${AppointmentEvents.Cancelled} ${id}`),
        ...batch.expired.map((id) => `${AppointmentEvents.Expired} ${id}`),
      ].sort(),
    );
  };

  describe('[RN-23] execuções concorrentes do job', () => {
    // CA-3.17: Dado o job rodando duas vezes ao mesmo tempo (ou em duas instâncias), então
    // cada pedido muda de estado uma vez só e há um único AppointmentEvent por transição.
    it('[CA-3.17] duas execuções em paralelo: um AppointmentEvent e um evento de domínio por pedido', async () => {
      const batch = await makeBatch();
      const events = capture();
      const results = await Promise.all([run(START), run(START)]);
      await expectBatchDoneOnce(batch, results, events);
    });

    it('[CA-3.17] as duas leem os mesmos candidatos antes de qualquer escrita: ainda uma transição por pedido', async () => {
      const batch = await makeBatch();
      const original: AppointmentRepository['findDueForApprovalDeadline'] =
        repository.findDueForApprovalDeadline.bind(repository);
      let reads = 0;
      let release!: () => void;
      const bothRead = new Promise<void>((r) => (release = r));
      jest
        .spyOn(repository, 'findDueForApprovalDeadline')
        .mockImplementation(async (...args) => {
          const rows = await original(...args);
          if (++reads === 2) release();
          await bothRead;
          return rows;
        });
      const events = capture();
      const results = await Promise.all([run(START), run(START)]);
      expect(reads).toBe(2);
      await expectBatchDoneOnce(batch, results, events);
    });
  });

  describe('[RN-23] falha numa linha (foco de revisão 3)', () => {
    it('a primeira linha falha no meio da transação: é desfeita, conta em failed e as demais seguem; a rodada seguinte a pega', async () => {
      const batch = await makeBatch();
      const original: AppointmentRepository['recordEvent'] =
        repository.recordEvent.bind(repository);
      let broken: string | null = null;
      jest.spyOn(repository, 'recordEvent').mockImplementation((tx, e) => {
        // Depois do UPDATE da linha, antes do commit.
        broken ??= e.appointmentId;
        if (e.appointmentId === broken) {
          return Promise.reject(new Error('falha injetada'));
        }
        return original(tx, e);
      });
      const events = capture();

      const result = await run(START);

      expect(result.failed).toBe(1);
      expect(result.cancelled + result.expired).toBe(4);
      expect(broken).not.toBeNull();
      const failedId = broken as unknown as string;
      expect((await rowOf(failedId)).status).toBe('PENDING');
      expect((await rowOf(failedId)).closedAt).toBeNull();
      expect(await auditOf(failedId)).toEqual([]);
      expect(
        await prisma.appointment.count({ where: { status: 'PENDING' } }),
      ).toBe(1);
      expect(await prisma.appointmentEvent.count()).toBe(4);
      expect(events.list()).toHaveLength(4);
      expect(
        events
          .list()
          .map((e) => (e.payload as { appointmentId: string }).appointmentId),
      ).not.toContain(failedId);

      jest.restoreAllMocks();
      const second = await run(START);
      expect(second.failed).toBe(0);
      expect(second.cancelled + second.expired).toBe(1);
      expect((await rowOf(failedId)).status).toBe(
        batch.timeout.includes(failedId) ? 'CANCELLED' : 'EXPIRED',
      );
      expect(await prisma.appointmentEvent.count()).toBe(5);
    });

    it('ouvinte que lança depois do commit não desfaz a linha nem interrompe a rodada', async () => {
      const batch = await makeBatch();
      const listener = (): void => {
        throw new Error('ouvinte quebrado');
      };
      const emitter = ctx.app.get(EventEmitter2);
      emitter.on(AppointmentEvents.Cancelled, listener);
      emitter.on(AppointmentEvents.Expired, listener);
      try {
        expect(await run(START)).toEqual({
          cancelled: 3,
          expired: 2,
          failed: 0,
        });
      } finally {
        emitter.off(AppointmentEvents.Cancelled, listener);
        emitter.off(AppointmentEvents.Expired, listener);
      }
      expect(
        await prisma.appointment.count({
          where: { id: { in: batch.all }, status: 'PENDING' },
        }),
      ).toBe(0);
    });
  });
});
