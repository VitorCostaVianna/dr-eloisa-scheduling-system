import { randomUUID } from 'node:crypto';
import type { AppointmentStatus } from '@prisma/client';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { ApproveAppointmentService } from '../../../src/scheduling/application/approve-appointment.service';
import { DirectBookingService } from '../../../src/scheduling/application/direct-booking.service';
import { EditAppointmentContactService } from '../../../src/scheduling/application/edit-appointment-contact.service';
import { PendingAppointmentsService } from '../../../src/scheduling/application/pending-appointments.service';
import { RejectAppointmentService } from '../../../src/scheduling/application/reject-appointment.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { AppointmentRepository } from '../../../src/scheduling/infra/appointment.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makeService,
  seedProfessional,
} from '../../support/factories';

// Decisões da dentista sobre pedidos (T3, T4, T13 em PENDING) contra o Postgres de teste;
// "agora" = segunda 02/11 08:00, salvo onde o teste diz outra coisa.
describe('Decisões sobre pedidos — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let approving: ApproveAppointmentService;
  let booking: DirectBookingService;
  let rejecting: RejectAppointmentService;
  let editing: EditAppointmentContactService;
  let pendings: PendingAppointmentsService;
  let repository: AppointmentRepository;
  let professionalId: string;

  const now = clinicInstant('2026-11-02 08:00');
  const MISSING_ID = '3f0c1c1e-8f4e-4c55-9a3e-2b7f6a1d9e10';

  // `async` para o throw síncrono do esqueleto virar rejeição.
  const approve = async (id: string, req: object = {}) =>
    approving.approve(professionalId, id, req);
  const reject = async (id: string, req: object = {}) =>
    rejecting.reject(professionalId, id, req);
  const rejectBatch = async (ids: string[]) =>
    rejecting.rejectBatch(professionalId, ids);
  const edit = async (id: string, req: object) =>
    editing.editContact(professionalId, id, req);

  /** Rejeição como valor: o teste afirma sobre o erro, não só que lançou. */
  const failureOf = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => null,
      (e: unknown) => e,
    );
  const expectDomain = (err: unknown, code: string, details?: object) => {
    if (!(err instanceof DomainError)) {
      throw new Error(`esperado DomainError ${code}, veio: ${String(err)}`);
    }
    expect(err.code).toBe(code);
    if (details) expect(err.details).toEqual(details);
  };
  const codeOf = (r: PromiseSettledResult<unknown>) => {
    if (r.status === 'fulfilled') return 'OK';
    const reason: unknown = r.reason;
    return reason instanceof DomainError ? reason.code : String(reason);
  };

  const rowOf = (id: string) =>
    prisma.appointment.findUniqueOrThrow({ where: { id } });
  const auditOf = (id: string) =>
    prisma.appointmentEvent.findMany({
      where: { appointmentId: id },
      orderBy: { seq: 'asc' },
    });

  let captured: ReturnType<typeof captureEvents> | null = null;
  const capture = () => (captured = captureEvents(ctx.app));

  /** Pedido de segunda 09/11 09:00 (30 min), feito 02/11 07:00: prazo 08/11 09:00. */
  const makePending = (
    extra: Partial<Parameters<typeof makeAppointment>[1]> = {},
  ) =>
    makeAppointment(prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-09 09:00'),
      createdAt: clinicInstant('2026-11-02 07:00'),
      status: 'PENDING',
      source: 'PUBLIC',
      contactName: 'Maria',
      contactEmail: 'maria@x.com',
      // Único por pedido: a coluna é UNIQUE.
      cancellationToken: randomUUID().padEnd(43, 'p'),
      ...extra,
    });
  /** CA-3.13/3.14: sábado 07/11 10:00 → segunda 09/11 08:00 (46h antes). */
  const makeCa314 = () =>
    makePending({
      startAt: clinicInstant('2026-11-09 08:00'),
      createdAt: clinicInstant('2026-11-07 10:00'),
    });

  /** O que o job das 24h fará (T6), pela mesma transição do repositório. */
  const timeoutLikeJob = async (
    tx: Parameters<AppointmentRepository['transition']>[0],
    id: string,
    at: Date,
  ) => {
    const res = await repository.transition(tx, {
      professionalId,
      id,
      from: ['PENDING'],
      data: {
        status: 'CANCELLED',
        cancelledBy: 'SYSTEM',
        cancelReason: 'APPROVAL_TIMEOUT',
        cancelledAt: at,
        closedAt: at,
      },
      event: { type: 'CANCELLED', actor: 'SYSTEM', toStatus: 'CANCELLED' },
    });
    expect(res.ok).toBe(true);
  };

  /** Marca se a promessa já terminou, sem consumir o resultado. */
  const track = (p: Promise<unknown>) => {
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

  /** Backends deste banco esperando qualquer lock. */
  const lockWaiters = async (): Promise<number> => {
    const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    return n;
  };

  /** Backends parados num lock que o backend `pid` segura. */
  const blockedBy = async (pid: number): Promise<number> => {
    const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
        AND ${pid}::int = ANY(pg_blocking_pids(pid))`;
    return n;
  };

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    approving = ctx.app.get(ApproveAppointmentService);
    booking = ctx.app.get(DirectBookingService);
    rejecting = ctx.app.get(RejectAppointmentService);
    editing = ctx.app.get(EditAppointmentContactService);
    pendings = ctx.app.get(PendingAppointmentsService);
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

  describe('[RN-20] aprovar', () => {
    // CA-3.11: Dado um pedido sem procedimento, quando a dentista aprova escolhendo um
    // procedimento de 60 min e o horário seguinte está livre, então CONFIRMED, serviceId
    // preenchido, endAt = startAt + 60, confirmedAt preenchido.
    it('[CA-3.11] sem procedimento, aprova com 60 min → CONFIRMED 09:00–10:00, um CONFIRMED na trilha e um appointment.confirmed (APPROVAL)', async () => {
      const service = await makeService(prisma, {
        professionalId,
        durationMinutes: 60,
      });
      const a = await makePending();
      const token = (await rowOf(a.id)).cancellationToken;
      const events = capture();
      await approve(a.id, { serviceId: service.id });
      const row = await rowOf(a.id);
      expect(row.status).toBe('CONFIRMED');
      expect(row.serviceId).toBe(service.id);
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 09:00'));
      expect(row.endAt).toEqual(clinicInstant('2026-11-09 10:00'));
      expect(row.confirmedAt).toEqual(now);
      expect(row.closedAt).toBeNull();
      expect(row.cancellationToken).toBe(token);
      const audit = await auditOf(a.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        type: 'CONFIRMED',
        actor: 'DENTIST',
        fromStatus: 'PENDING',
        toStatus: 'CONFIRMED',
      });
      expect(events.list()).toEqual([
        {
          name: AppointmentEvents.Confirmed,
          payload: {
            appointmentId: a.id,
            auditEventId: audit[0].id,
            occurredAt: now.toISOString(),
            actor: 'DENTIST',
            via: 'APPROVAL',
            notifyPatient: true,
          },
        },
      ]);
    });

    // CA-3.11: Se o horário seguinte estiver ocupado, 409 e o pedido continua PENDING.
    it('[CA-3.11] horário seguinte ocupado → APPOINTMENT_OVERLAP com o conflitante, pedido inalterado, nenhum evento', async () => {
      const service = await makeService(prisma, {
        professionalId,
        durationMinutes: 60,
      });
      const a = await makePending();
      const next = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:30'),
        status: 'CONFIRMED',
        contactName: 'Ana',
        contactEmail: 'ana@x.com',
      });
      const before = await rowOf(a.id);
      const events = capture();
      const err = await failureOf(approve(a.id, { serviceId: service.id }));
      expectDomain(err, 'APPOINTMENT_OVERLAP', {
        conflicts: [
          {
            id: next.id,
            startAt: clinicInstant('2026-11-09 09:30').toISOString(),
            endAt: clinicInstant('2026-11-09 10:00').toISOString(),
            patientName: 'Ana',
            status: 'CONFIRMED',
          },
        ],
      });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    // CA-3.11: Dado que ela ajusta a duração para 105 min na aprovação (acima de 90, passo
    // de 15), então é aceito se não houver conflito.
    it('[CA-3.11] duração 105 min → CONFIRMED 09:00–10:45', async () => {
      const a = await makePending();
      await approve(a.id, { durationMinutes: 105 });
      const row = await rowOf(a.id);
      expect(row.status).toBe('CONFIRMED');
      expect(row.serviceId).toBeNull();
      expect(row.endAt).toEqual(clinicInstant('2026-11-09 10:45'));
    });

    it('sem durationMinutes e sem trocar o procedimento → mantém a duração atual', async () => {
      const a = await makePending({ durationMinutes: 45 });
      await approve(a.id);
      const row = await rowOf(a.id);
      expect(row.status).toBe('CONFIRMED');
      expect(row.endAt).toEqual(clinicInstant('2026-11-09 09:45'));
    });

    it('durationMinutes informada vence a do procedimento novo', async () => {
      const service = await makeService(prisma, {
        professionalId,
        durationMinutes: 60,
      });
      const a = await makePending();
      await approve(a.id, { serviceId: service.id, durationMinutes: 15 });
      expect((await rowOf(a.id)).endAt).toEqual(
        clinicInstant('2026-11-09 09:15'),
      );
    });

    it.each([0, 20, 495, 30.5])(
      'duração %p → INVALID_DURATION, nada muda',
      async (durationMinutes) => {
        const a = await makePending();
        const before = await rowOf(a.id);
        expectDomain(
          await failureOf(approve(a.id, { durationMinutes })),
          'INVALID_DURATION',
        );
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
      },
    );

    // Foco da revisão 4.
    it.each([false, true])(
      'procedimento desativado depois do pedido e mantido (serviceId reenviado: %p) → aceito',
      async (resend) => {
        const service = await makeService(prisma, {
          professionalId,
          durationMinutes: 60,
          active: false,
        });
        const a = await makePending({
          serviceId: service.id,
          durationMinutes: 60,
        });
        await approve(a.id, resend ? { serviceId: service.id } : {});
        const row = await rowOf(a.id);
        expect(row.status).toBe('CONFIRMED');
        expect(row.serviceId).toBe(service.id);
        expect(row.endAt).toEqual(clinicInstant('2026-11-09 10:00'));
      },
    );

    it.each(['desativado', 'inexistente'])(
      'trocar para procedimento %s → PROCEDURE_INACTIVE, nada muda',
      async (kind) => {
        const other = await makeService(prisma, {
          professionalId,
          active: false,
        });
        const serviceId = kind === 'desativado' ? other.id : MISSING_ID;
        const a = await makePending();
        const before = await rowOf(a.id);
        expectDomain(
          await failureOf(approve(a.id, { serviceId })),
          'PROCEDURE_INACTIVE',
        );
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
      },
    );

    it.each<[AppointmentStatus]>([['CONFIRMED'], ['REJECTED'], ['CANCELLED']])(
      'aprovar %s → INVALID_STATE com currentStatus',
      async (status) => {
        const a = await makePending({
          status,
          closedAt: status === 'CONFIRMED' ? null : now,
        });
        expectDomain(await failureOf(approve(a.id)), 'INVALID_STATE', {
          currentStatus: status,
        });
        expect(await prisma.appointmentEvent.count()).toBe(0);
      },
    );

    it('id inexistente → NOT_FOUND', async () => {
      expectDomain(await failureOf(approve(MISSING_ID)), 'NOT_FOUND');
    });

    // Aprovação com duração maior × marcação no trecho estendido, com um terceiro escritor
    // sem commit nesse trecho: as duas param na exclusion constraint e, no rollback dele,
    // passam a esperar uma pela outra.
    it('[BUG 2026-12-05] aprovar com duração maior × marcação direta no trecho estendido, com um terceiro escritor sem commit → sem 40P01: aprovação grava, marcação APPOINTMENT_OVERLAP', async () => {
      /** 'ok', o código do DomainError, ou o erro cru (é o que viraria 500, ex.: 40P01). */
      const outcomeOf = (p: Promise<unknown>): Promise<string> =>
        p.then(
          () => 'ok',
          (e: unknown) => {
            if (e instanceof DomainError) return e.code;
            const text =
              e instanceof Error ? `${e.name}: ${e.message}` : String(e);
            const deadlock = /40P01|deadlock/i.test(text) ? ' [DEADLOCK]' : '';
            return `ERRO NÃO MAPEADO${deadlock} ${text.replace(/\s+/g, ' ').slice(-300)}`;
          },
        );
      // Dado: o pedido 09:00–09:30 e, em C, um CONFIRMED 09:30–10:00 ainda sem commit
      const a = await makePending();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let taken!: () => void;
      const isTaken = new Promise<void>((r) => (taken = r));
      const rollback = new Error('rollback de C');
      const third = failureOf(
        prisma.$transaction(
          async (tx) => {
            await makeAppointment(tx as unknown as PrismaService, {
              professionalId,
              startAt: clinicInstant('2026-11-09 09:30'),
              status: 'CONFIRMED',
            });
            taken();
            await gate;
            throw rollback;
          },
          { maxWait: 10_000, timeout: 15_000 },
        ),
      );
      await Promise.race([isTaken, third]);
      const events = capture();
      let approval: Promise<string>;
      let booked: Promise<string>;
      try {
        // Quando: aprovar com 60 min e, com ela já parada, marcar 09:30 direto
        approval = outcomeOf(approve(a.id, { durationMinutes: 60 }));
        const approvalState = track(approval);
        await until(
          async () => approvalState.settled || (await lockWaiters()) === 1,
          'aprovação esperando um lock ou concluída',
        );
        booked = outcomeOf(
          booking.create(professionalId, {
            startAt: clinicInstant('2026-11-09 09:30').toISOString(),
            durationMinutes: 30,
            name: 'Bia',
            phone: '31988887777',
            idempotencyKey: randomUUID(),
            notifyPatient: false,
          }),
        );
        const bookedState = track(booked);
        await until(
          async () => bookedState.settled || (await lockWaiters()) === 2,
          'marcação esperando um lock ou concluída',
        );
        expect({
          aprovacaoConcluiu: approvalState.settled,
          marcacaoConcluiu: bookedState.settled,
          esperandoLock: await lockWaiters(),
        }).toEqual({
          aprovacaoConcluiu: false,
          marcacaoConcluiu: false,
          esperandoLock: 2,
        });
      } finally {
        release();
        expect(await third).toBe(rollback);
      }
      // Então
      expect({ aprovacao: await approval, marcacao: await booked }).toEqual({
        aprovacao: 'ok',
        marcacao: 'APPOINTMENT_OVERLAP',
      });
      const rows = await prisma.appointment.findMany();
      expect(rows.map((r) => [r.id, r.status, r.startAt, r.endAt])).toEqual([
        [
          a.id,
          'CONFIRMED',
          clinicInstant('2026-11-09 09:00'),
          clinicInstant('2026-11-09 10:00'),
        ],
      ]);
      expect((await auditOf(a.id)).map((e) => e.type)).toEqual(['CONFIRMED']);
      expect(await prisma.appointmentEvent.count()).toBe(1);
      expect(events.list().map((e) => e.name)).toEqual([
        AppointmentEvents.Confirmed,
      ]);
    }, 30_000);
  });

  describe('[RN-26] prazo determinístico', () => {
    // CA-3.14: Dado o mesmo pedido [criado sábado 07/11 10:00 para segunda 09/11 08:00],
    // quando a dentista tenta aprovar domingo 08/11 08:01 e o job ainda não rodou, então
    // 409 "pedido expirou".
    it.each(['2026-11-08 08:00', '2026-11-08 08:01'])(
      '[CA-3.14] aprovar %s sem o job → APPROVAL_EXPIRED, nada muda',
      async (at) => {
        const a = await makeCa314();
        const before = await rowOf(a.id);
        ctx.clock.current = clinicInstant(at);
        const events = capture();
        expectDomain(await failureOf(approve(a.id)), 'APPROVAL_EXPIRED', {
          currentStatus: 'PENDING',
        });
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
        expect(events.list()).toEqual([]);
      },
    );

    it('[CA-3.14] aprovar domingo 07:59 → CONFIRMED', async () => {
      const a = await makeCa314();
      ctx.clock.current = clinicInstant('2026-11-08 07:59');
      await approve(a.id);
      expect((await rowOf(a.id)).status).toBe('CONFIRMED');
    });

    it('pedido em cima da hora: às 08:00 de segunda APPROVAL_EXPIRED; às 07:59 aprova', async () => {
      const a = await makePending({
        startAt: clinicInstant('2026-11-09 08:00'),
        createdAt: clinicInstant('2026-11-08 09:00'),
      });
      ctx.clock.current = clinicInstant('2026-11-09 08:00');
      expectDomain(await failureOf(approve(a.id)), 'APPROVAL_EXPIRED');
      ctx.clock.current = clinicInstant('2026-11-09 07:59');
      await approve(a.id);
      expect((await rowOf(a.id)).status).toBe('CONFIRMED');
    });

    // A guarda de prazo também vai no WHERE do UPDATE (arquitetura 2.8): a 1ª leitura é
    // falsificada (início um mês depois), então só o WHERE pode recusar a linha real.
    const staleFirstRead = () => {
      const original = repository.findById.bind(
        repository,
      ) as AppointmentRepository['findById'];
      jest
        .spyOn(repository, 'findById')
        .mockImplementationOnce(async (db, p, id) => {
          const real = await original(db, p, id);
          if (!real) return real;
          const startAt = clinicInstant('2026-12-09 09:00');
          const lastMinute =
            real.createdAt.getTime() >= real.startAt.getTime() - 24 * 3_600_000;
          return {
            ...real,
            startAt,
            endAt: new Date(startAt.getTime() + 30 * 60_000),
            createdAt: lastMinute
              ? new Date(startAt.getTime() - 3_600_000)
              : real.createdAt,
          };
        });
    };

    it.each<[string, (id: string) => Promise<unknown>]>([
      ['aprovar', (id) => approve(id)],
      ['recusar', (id) => reject(id)],
      ['editar contato', (id) => edit(id, { notes: 'nova' })],
    ])(
      '%s: o WHERE do UPDATE barra o pedido vencido mesmo com leitura que o via aberto',
      async (_label, act) => {
        const a = await makeCa314();
        const before = await rowOf(a.id);
        ctx.clock.current = clinicInstant('2026-11-08 08:01');
        staleFirstRead();
        const events = capture();
        expectDomain(await failureOf(act(a.id)), 'APPROVAL_EXPIRED', {
          currentStatus: 'PENDING',
        });
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
        expect(events.list()).toEqual([]);
      },
    );

    it('aprovar em cima da hora já iniciado: o WHERE também barra', async () => {
      const a = await makePending({
        startAt: clinicInstant('2026-11-09 08:00'),
        createdAt: clinicInstant('2026-11-08 09:00'),
      });
      const before = await rowOf(a.id);
      ctx.clock.current = clinicInstant('2026-11-09 08:01');
      staleFirstRead();
      expectDomain(await failureOf(approve(a.id)), 'APPROVAL_EXPIRED');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    // CA-3.14: [...] e, depois do job, o pedido está CANCELLED. O job ainda não existe; aqui
    // a transição dele é feita pelo repositório, com a aprovação concorrendo.
    it('[CA-3.14] aprovar enquanto o cancelamento do prazo está em curso → INVALID_STATE CANCELLED, um único AppointmentEvent', async () => {
      const a = await makeCa314();
      ctx.clock.current = clinicInstant('2026-11-08 07:59');
      const events = capture();
      let pending: Promise<unknown> | undefined;
      await prisma.$transaction(
        async (tx) => {
          await timeoutLikeJob(tx, a.id, clinicInstant('2026-11-08 08:00'));
          const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`
            SELECT pg_backend_pid() AS pid`;
          pending = failureOf(approve(a.id));
          const state = track(pending);
          // A prova da intercalação: a aprovação está parada num lock desta transação.
          await until(
            async () => state.settled || (await blockedBy(pid)) === 1,
            'aprovação esperando o cancelamento do prazo ou concluída',
          );
          expect({
            concluiu: state.settled,
            esperando: await blockedBy(pid),
          }).toEqual({ concluiu: false, esperando: 1 });
        },
        { timeout: 10_000 },
      );
      expectDomain(await pending, 'INVALID_STATE', {
        currentStatus: 'CANCELLED',
      });
      expect((await rowOf(a.id)).status).toBe('CANCELLED');
      const audit = await auditOf(a.id);
      expect(audit.map((e) => e.type)).toEqual(['CANCELLED']);
      expect(events.list()).toEqual([]);
    });

    it('aprovar × cancelamento do prazo simultâneos: um vence, um único AppointmentEvent', async () => {
      const a = await makeCa314();
      ctx.clock.current = clinicInstant('2026-11-08 07:59');
      const job = () =>
        prisma.$transaction(async (tx) => {
          await repository.lockById(tx, professionalId, a.id);
          const current = await tx.appointment.findUniqueOrThrow({
            where: { id: a.id },
          });
          if (current.status !== 'PENDING') return;
          await timeoutLikeJob(tx, a.id, clinicInstant('2026-11-08 08:00'));
        });
      const [approval, timeout] = await Promise.allSettled([
        approve(a.id),
        job(),
      ]);
      expect(timeout.status).toBe('fulfilled');
      const status = (await rowOf(a.id)).status;
      expect(['CONFIRMED', 'CANCELLED']).toContain(status);
      expect(codeOf(approval)).toBe(
        status === 'CONFIRMED' ? 'OK' : 'INVALID_STATE',
      );
      expect(await auditOf(a.id)).toHaveLength(1);
    });

    // CA-3.34: Dado um PENDING criado com mais de 24h de antecedência, "agora" ≥ startAt −
    // 24h e o job ainda sem rodar, quando a dentista recusa ou edita o contato, então 409
    // APPROVAL_EXPIRED e nada muda.
    it.each<[string, (id: string) => Promise<unknown>]>([
      ['recusar', (id) => reject(id, { rejectionMessage: 'x' })],
      ['editar contato', (id) => edit(id, { contactEmail: 'novo@x.com' })],
      ['editar sem mudança', (id) => edit(id, { contactName: 'Maria' })],
    ])(
      '[CA-3.34] %s depois do prazo → APPROVAL_EXPIRED, nada muda',
      async (_label, act) => {
        const a = await makeCa314();
        const before = await rowOf(a.id);
        ctx.clock.current = clinicInstant('2026-11-08 08:00');
        const events = capture();
        expectDomain(await failureOf(act(a.id)), 'APPROVAL_EXPIRED', {
          currentStatus: 'PENDING',
        });
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
        expect(events.list()).toEqual([]);
      },
    );

    // CA-3.22: vencidos (prazo ou início) não são pedidos a decidir.
    it('[CA-3.22] lista e contador deixam de fora vencidos e não pendentes, ordenados por início', async () => {
      const later = await makePending({
        startAt: clinicInstant('2026-11-11 09:00'),
      });
      const sooner = await makePending();
      // Prazo vencido (pedido antigo, início amanhã 07:00).
      await makePending({
        startAt: clinicInstant('2026-11-03 07:00'),
        createdAt: clinicInstant('2026-11-01 06:00'),
      });
      // Em cima da hora já iniciado.
      await makePending({
        startAt: clinicInstant('2026-11-02 07:30'),
        createdAt: clinicInstant('2026-11-02 07:00'),
      });
      await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 09:00'),
        status: 'CONFIRMED',
      });
      const view = await (async () => pendings.list(professionalId))();
      expect(view.items.map((i) => i.id)).toEqual([sooner.id, later.id]);
      expect(await pendings.count(professionalId)).toBe(2);
    });
  });

  describe('[RN-21] recusar', () => {
    // CA-3.12: Dado um PENDING, quando ela recusa sem texto, então REJECTED, closedAt
    // preenchido.
    it('[CA-3.12] sem texto → REJECTED, closedAt = agora, um REJECTED na trilha, um appointment.rejected', async () => {
      const a = await makePending();
      const events = capture();
      await reject(a.id);
      const row = await rowOf(a.id);
      expect(row.status).toBe('REJECTED');
      expect(row.closedAt).toEqual(now);
      expect(row.rejectionMessage).toBeNull();
      expect(row.suggestedStartAt).toBeNull();
      expect(row.confirmedAt).toBeNull();
      const audit = await auditOf(a.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        type: 'REJECTED',
        actor: 'DENTIST',
        fromStatus: 'PENDING',
        toStatus: 'REJECTED',
      });
      expect(events.list()).toEqual([
        {
          name: AppointmentEvents.Rejected,
          payload: {
            appointmentId: a.id,
            auditEventId: audit[0].id,
            occurredAt: now.toISOString(),
            actor: 'DENTIST',
          },
        },
      ]);
    });

    // CA-3.27: sugestão no passado → 422.
    it.each(['2026-11-02 07:00', '2026-11-02 08:00'])(
      '[CA-3.27] sugestão %s (não futura) → START_IN_PAST, nada muda',
      async (at) => {
        const a = await makePending();
        const before = await rowOf(a.id);
        expectDomain(
          await failureOf(
            reject(a.id, { suggestedStartAt: clinicInstant(at).toISOString() }),
          ),
          'START_IN_PAST',
        );
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
      },
    );

    it('recusar CONFIRMED → INVALID_STATE', async () => {
      const a = await makePending({ status: 'CONFIRMED' });
      expectDomain(await failureOf(reject(a.id)), 'INVALID_STATE', {
        currentStatus: 'CONFIRMED',
      });
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    it('lote misto: recusa os abertos; pula vencido, confirmado e inexistente com o código', async () => {
      const one = await makePending();
      const two = await makePending({
        startAt: clinicInstant('2026-11-10 09:00'),
      });
      const expired = await makePending({
        startAt: clinicInstant('2026-11-03 07:00'),
        createdAt: clinicInstant('2026-11-01 06:00'),
      });
      const confirmed = await makePending({
        startAt: clinicInstant('2026-11-11 09:00'),
        status: 'CONFIRMED',
      });
      const events = capture();
      const res = await rejectBatch([
        one.id,
        expired.id,
        confirmed.id,
        MISSING_ID,
        two.id,
      ]);
      expect([...res.rejected].sort()).toEqual([one.id, two.id].sort());
      expect(res.skipped).toHaveLength(3);
      expect(res.skipped).toEqual(
        expect.arrayContaining([
          { id: expired.id, code: 'APPROVAL_EXPIRED' },
          { id: confirmed.id, code: 'INVALID_STATE' },
          { id: MISSING_ID, code: 'NOT_FOUND' },
        ]),
      );
      expect((await rowOf(one.id)).status).toBe('REJECTED');
      expect((await rowOf(two.id)).closedAt).toEqual(now);
      expect((await rowOf(expired.id)).status).toBe('PENDING');
      expect((await rowOf(confirmed.id)).status).toBe('CONFIRMED');
      expect(await prisma.appointmentEvent.count()).toBe(2);
      expect(events.list().map((e) => e.name)).toEqual([
        AppointmentEvents.Rejected,
        AppointmentEvents.Rejected,
      ]);
    });

    it('lote com id repetido: um único AppointmentEvent', async () => {
      const a = await makePending();
      await rejectBatch([a.id, a.id]);
      expect((await rowOf(a.id)).status).toBe('REJECTED');
      expect(await prisma.appointmentEvent.count()).toBe(1);
    });
  });

  describe('[RN-38] editar contato de PENDING', () => {
    // CA-3.31: Dado um PENDING, quando a dentista edita notes e contactEmail, então
    // continua PENDING, com o mesmo prazo de 24h, e o token é rotacionado (RN-38).
    it('[CA-3.31] notes + contactEmail → PENDING, mesmos createdAt/startAt, token novo, CONTACT_UPDATED PENDING→PENDING', async () => {
      const a = await makePending();
      const before = await rowOf(a.id);
      const events = capture();
      await edit(a.id, { notes: 'Trazer exame', contactEmail: 'novo@x.com' });
      const row = await rowOf(a.id);
      expect(row.status).toBe('PENDING');
      expect(row.createdAt).toEqual(before.createdAt);
      expect(row.startAt).toEqual(before.startAt);
      expect(row.endAt).toEqual(before.endAt);
      expect(row.confirmedAt).toBeNull();
      expect(row.notes).toBe('Trazer exame');
      expect(row.contactEmail).toBe('novo@x.com');
      expect(row.cancellationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(row.cancellationToken).not.toBe(before.cancellationToken);
      const audit = await auditOf(a.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        type: 'CONTACT_UPDATED',
        fromStatus: 'PENDING',
        toStatus: 'PENDING',
      });
      expect(events.list().map((e) => e.name)).toEqual([
        AppointmentEvents.ContactUpdated,
      ]);
    });

    it('remover o e-mail de um PENDING anula o token', async () => {
      const a = await makePending();
      await edit(a.id, { contactEmail: null });
      const row = await rowOf(a.id);
      expect(row.status).toBe('PENDING');
      expect(row.cancellationToken).toBeNull();
    });

    it('PENDING aberto sem mudança: aceita, sem evento', async () => {
      const a = await makePending();
      await edit(a.id, { contactName: 'Maria' });
      expect((await rowOf(a.id)).status).toBe('PENDING');
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });
  });

  describe('[RN-26] corridas', () => {
    it('aprovar × recusar: uma vence, a outra INVALID_STATE, um AppointmentEvent e um evento de domínio', async () => {
      const a = await makePending();
      const events = capture();
      const results = await Promise.allSettled([approve(a.id), reject(a.id)]);
      expect(results.map(codeOf).sort()).toEqual(['INVALID_STATE', 'OK']);
      const approved = results[0].status === 'fulfilled';
      expect((await rowOf(a.id)).status).toBe(
        approved ? 'CONFIRMED' : 'REJECTED',
      );
      expect((await auditOf(a.id)).map((e) => e.type)).toEqual([
        approved ? 'CONFIRMED' : 'REJECTED',
      ]);
      expect(events.list().map((e) => e.name)).toEqual([
        approved ? AppointmentEvents.Confirmed : AppointmentEvents.Rejected,
      ]);
    });

    it('aprovar × editar contato: ambos valem em alguma ordem, sem edição perdida', async () => {
      const a = await makePending();
      const results = await Promise.allSettled([
        approve(a.id),
        edit(a.id, { notes: 'Trazer exame' }),
      ]);
      expect(results.map(codeOf)).toEqual(['OK', 'OK']);
      const row = await rowOf(a.id);
      expect(row.status).toBe('CONFIRMED');
      expect(row.notes).toBe('Trazer exame');
      const audit = await auditOf(a.id);
      expect(audit.map((e) => e.type).sort()).toEqual([
        'CONFIRMED',
        'CONTACT_UPDATED',
      ]);
      // A trilha encadeia: o fromStatus do 2º é o toStatus do 1º.
      expect(audit[0].fromStatus).toBe('PENDING');
      expect(audit[1].fromStatus).toBe(audit[0].toStatus);
    });

    it('recusar × editar contato: termina REJECTED; a edição vale antes ou recebe INVALID_STATE', async () => {
      const a = await makePending();
      const [rejection, edition] = await Promise.allSettled([
        reject(a.id),
        edit(a.id, { notes: 'Trazer exame' }),
      ]);
      expect(codeOf(rejection)).toBe('OK');
      const row = await rowOf(a.id);
      expect(row.status).toBe('REJECTED');
      const types = (await auditOf(a.id)).map((e) => e.type);
      if (edition.status === 'fulfilled') {
        expect(types).toEqual(['CONTACT_UPDATED', 'REJECTED']);
        expect(row.notes).toBe('Trazer exame');
      } else {
        expect(codeOf(edition)).toBe('INVALID_STATE');
        expect(types).toEqual(['REJECTED']);
        expect(row.notes).toBeNull();
      }
    });
  });
});
