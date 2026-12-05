import { randomUUID } from 'node:crypto';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { ApproveAppointmentService } from '../../../src/scheduling/application/approve-appointment.service';
import { CancelAppointmentService } from '../../../src/scheduling/application/cancel-appointment.service';
import { PatientCancellationService } from '../../../src/scheduling/application/patient-cancellation.service';
import { RejectAppointmentService } from '../../../src/scheduling/application/reject-appointment.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { AppointmentRepository } from '../../../src/scheduling/infra/appointment.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import { makeAppointment, seedProfessional } from '../../support/factories';

// Cancelamento pelo link (T5, T5b, T10) contra o Postgres de teste; "agora" = segunda
// 02/11 08:00, salvo onde o teste diz outra coisa.
describe('Cancelamento pelo link — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let cancelling: PatientCancellationService;
  let approving: ApproveAppointmentService;
  let rejecting: RejectAppointmentService;
  let dentistCancelling: CancelAppointmentService;
  let repository: AppointmentRepository;
  let professionalId: string;

  const now = clinicInstant('2026-11-02 08:00');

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

  const makeLinked = async (
    extra: Partial<Parameters<typeof makeAppointment>[1]> = {},
  ) => {
    // Único por agendamento: a coluna é UNIQUE.
    const token = randomUUID().padEnd(43, 'k');
    const { id } = await makeAppointment(prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-09 09:00'),
      createdAt: clinicInstant('2026-11-02 07:00'),
      status: 'PENDING',
      source: 'PUBLIC',
      contactName: 'Maria',
      contactEmail: 'maria@x.com',
      cancellationToken: token,
      ...extra,
    });
    return { id, token };
  };
  /** CA-3.13/3.28: sábado 07/11 10:00 → segunda 09/11 08:00 (46h antes). */
  const makeCa328 = () =>
    makeLinked({
      startAt: clinicInstant('2026-11-09 08:00'),
      createdAt: clinicInstant('2026-11-07 10:00'),
    });

  /** T6: a mesma função do job (RN-54). */
  const job = (id: string, at: Date) =>
    prisma.$transaction((tx) =>
      repository.cancelForApprovalTimeout(tx, id, at),
    );

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    cancelling = ctx.app.get(PatientCancellationService);
    approving = ctx.app.get(ApproveAppointmentService);
    rejecting = ctx.app.get(RejectAppointmentService);
    dentistCancelling = ctx.app.get(CancelAppointmentService);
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

  describe('[RN-50] cancelar pelo link', () => {
    // CA-3.18: Dado o link de um PENDING (dentro do prazo) ou CONFIRMED futuro, [...]
    // clicando, CANCELLED, cancelledBy = PATIENT.
    it.each(['PENDING', 'CONFIRMED'] as const)(
      '[CA-3.18] %s futuro → CANCELLED por PATIENT, um AppointmentEvent e um appointment.cancelled depois do commit',
      async (status) => {
        const a = await makeLinked({ status });
        const events = capture();
        const res = await cancelling.confirm(a.token);
        expect(res).toEqual({ status: 'CANCELLED', cancelReason: 'PATIENT' });
        const row = await rowOf(a.id);
        expect(row).toMatchObject({
          status: 'CANCELLED',
          cancelledBy: 'PATIENT',
          cancelReason: 'PATIENT',
          cancelledAt: now,
          closedAt: now,
          cancellationToken: a.token,
        });
        const audit = await auditOf(a.id);
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({
          type: 'CANCELLED',
          actor: 'PATIENT',
          fromStatus: status,
          toStatus: 'CANCELLED',
        });
        expect(events.list()).toEqual([
          {
            name: AppointmentEvents.Cancelled,
            payload: {
              appointmentId: a.id,
              auditEventId: audit[0].id,
              occurredAt: now.toISOString(),
              actor: 'PATIENT',
              reason: 'PATIENT',
              previousStatus: status,
              notifyPatient: true,
            },
          },
        ]);
      },
    );
  });

  describe('[RN-54] pendente com prazo vencido', () => {
    // CA-3.28: quando o paciente abre o link (lookup) [...] o banco não muda.
    it('[CA-3.28] lookup domingo 08/11 08:02 → estado efetivo, sem botão, banco e eventos intactos', async () => {
      const a = await makeCa328();
      ctx.clock.current = clinicInstant('2026-11-08 08:02');
      const before = await rowOf(a.id);
      const events = capture();
      expect(await cancelling.lookup(a.token)).toEqual({
        startAt: clinicInstant('2026-11-09 08:00').toISOString(),
        endAt: clinicInstant('2026-11-09 08:30').toISOString(),
        procedureName: null,
        status: 'CANCELLED',
        cancelReason: 'APPROVAL_TIMEOUT',
        canCancel: false,
      });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    // CA-3.28: confirm → CANCELLED com cancelledBy = SYSTEM, cancelReason =
    // APPROVAL_TIMEOUT, sem aviso de "paciente cancelou". RN-54: vale depois do início.
    it.each(['2026-11-08 08:00', '2026-11-08 08:02', '2026-11-09 08:30'])(
      '[CA-3.28] confirm em %s → SYSTEM + APPROVAL_TIMEOUT, um evento SYSTEM',
      async (local) => {
        const a = await makeCa328();
        const at = clinicInstant(local);
        ctx.clock.current = at;
        const events = capture();
        expect(await cancelling.confirm(a.token)).toEqual({
          status: 'CANCELLED',
          cancelReason: 'APPROVAL_TIMEOUT',
        });
        expect(await rowOf(a.id)).toMatchObject({
          status: 'CANCELLED',
          cancelledBy: 'SYSTEM',
          cancelReason: 'APPROVAL_TIMEOUT',
          cancelledAt: at,
          closedAt: at,
        });
        const audit = await auditOf(a.id);
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({
          type: 'CANCELLED',
          actor: 'SYSTEM',
          fromStatus: 'PENDING',
          toStatus: 'CANCELLED',
        });
        expect(events.list()).toEqual([
          {
            name: AppointmentEvents.Cancelled,
            payload: {
              appointmentId: a.id,
              auditEventId: audit[0].id,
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

    it('[CA-3.28] 07/11 → um milissegundo antes do prazo ainda é cancelamento do paciente', async () => {
      const a = await makeCa328();
      ctx.clock.current = new Date(
        clinicInstant('2026-11-08 08:00').getTime() - 1,
      );
      expect(await cancelling.confirm(a.token)).toEqual({
        status: 'CANCELLED',
        cancelReason: 'PATIENT',
      });
    });

    // RN-54: T5b e T6 pela mesma função.
    it('[CA-3.28] cancelForApprovalTimeout → { auditEventId } da trilha SYSTEM, sem emitir evento', async () => {
      const a = await makeCa328();
      const at = clinicInstant('2026-11-08 08:00');
      const events = capture();
      const result: unknown = await job(a.id, at);
      const audit = await auditOf(a.id);
      expect(audit).toHaveLength(1);
      expect(result).toEqual({ auditEventId: audit[0].id });
      expect(audit[0]).toMatchObject({
        type: 'CANCELLED',
        actor: 'SYSTEM',
        fromStatus: 'PENDING',
        toStatus: 'CANCELLED',
      });
      expect(await rowOf(a.id)).toMatchObject({
        status: 'CANCELLED',
        cancelledBy: 'SYSTEM',
        cancelReason: 'APPROVAL_TIMEOUT',
        cancelledAt: at,
        closedAt: at,
      });
      expect(events.list()).toEqual([]);
    });

    it.each<[string, string, string, 'PENDING' | 'CONFIRMED' | 'CANCELLED']>([
      ['dentro do prazo', '2026-11-07 10:00', '2026-11-08 07:59', 'PENDING'],
      [
        'em cima da hora, antes do início',
        '2026-11-08 09:00',
        '2026-11-09 07:00',
        'PENDING',
      ],
      [
        'em cima da hora, depois do início',
        '2026-11-08 09:00',
        '2026-11-09 08:30',
        'PENDING',
      ],
      ['confirmado', '2026-11-07 10:00', '2026-11-08 08:02', 'CONFIRMED'],
      ['já cancelado', '2026-11-07 10:00', '2026-11-08 08:02', 'CANCELLED'],
    ])(
      'cancelForApprovalTimeout em pedido %s → null, nada gravado',
      async (_label, created, at, status) => {
        const a = await makeLinked({
          startAt: clinicInstant('2026-11-09 08:00'),
          createdAt: clinicInstant(created),
          status,
        });
        const before = await rowOf(a.id);
        expect(await job(a.id, clinicInstant(at))).toBeNull();
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
      },
    );
  });

  // Cada corrida roda em vários pedidos para variar a intercalação.
  const ROUNDS = [1, 2, 3, 4, 5];

  describe('[RN-50] corridas do confirm', () => {
    it.each<[string, 'PENDING' | 'CONFIRMED']>([
      ['T5', 'PENDING'],
      ['T10', 'CONFIRMED'],
    ])(
      'confirm × confirm (%s): um vence, o outro INVALID_STATE, um AppointmentEvent e um evento de domínio',
      async (_t, status) => {
        for (const round of ROUNDS) {
          const a = await makeLinked({
            status,
            startAt: clinicInstant(`2026-11-1${round} 09:00`),
          });
          const events = capture();
          const results = await Promise.allSettled([
            cancelling.confirm(a.token),
            cancelling.confirm(a.token),
          ]);
          expect(results.map(codeOf).sort()).toEqual(['INVALID_STATE', 'OK']);
          expect(await auditOf(a.id)).toHaveLength(1);
          expect(events.list()).toHaveLength(1);
          events.restore();
        }
      },
    );

    it('confirm × confirm (T5b): um AppointmentEvent SYSTEM e um evento de domínio', async () => {
      for (const round of ROUNDS) {
        const a = await makeLinked({
          startAt: clinicInstant(
            `2026-11-09 ${String(7 + round).padStart(2, '0')}:00`,
          ),
          createdAt: clinicInstant('2026-11-02 07:00'),
        });
        ctx.clock.current = clinicInstant('2026-11-08 14:00');
        const events = capture();
        const results = await Promise.allSettled([
          cancelling.confirm(a.token),
          cancelling.confirm(a.token),
        ]);
        const codes = results.map(codeOf);
        expect(codes).toContain('OK');
        for (const c of codes) expect(['OK', 'INVALID_STATE']).toContain(c);
        const audit = await auditOf(a.id);
        expect(audit.map((e) => e.actor)).toEqual(['SYSTEM']);
        expect(events.list()).toHaveLength(1);
        events.restore();
      }
    });

    // RN-54: o resultado não depende de quem chegou primeiro, o job ou o paciente.
    it('[CA-3.28] confirm × job, ambos depois do prazo: SYSTEM + APPROVAL_TIMEOUT, um AppointmentEvent', async () => {
      const at = clinicInstant('2026-11-08 14:00');
      for (const round of ROUNDS) {
        const a = await makeLinked({
          startAt: clinicInstant(
            `2026-11-09 ${String(7 + round).padStart(2, '0')}:00`,
          ),
        });
        ctx.clock.current = at;
        const [patient, sweep] = await Promise.allSettled([
          cancelling.confirm(a.token),
          job(a.id, at),
        ]);
        expect(sweep.status).toBe('fulfilled');
        expect(['OK', 'INVALID_STATE']).toContain(codeOf(patient));
        // Quem perdeu para o job não pode responder como cancelamento do paciente.
        if (patient.status === 'fulfilled') {
          expect(patient.value.cancelReason).toBe('APPROVAL_TIMEOUT');
        }
        expect(await rowOf(a.id)).toMatchObject({
          cancelledBy: 'SYSTEM',
          cancelReason: 'APPROVAL_TIMEOUT',
        });
        expect(await auditOf(a.id)).toHaveLength(1);
      }
    });

    it('confirm às 07:59 × job às 08:00: um vence, um AppointmentEvent coerente com a linha', async () => {
      ctx.clock.current = clinicInstant('2026-11-08 07:59');
      const a = await makeCa328();
      const [patient, sweep] = await Promise.allSettled([
        cancelling.confirm(a.token),
        job(a.id, clinicInstant('2026-11-08 08:00')),
      ]);
      expect(sweep.status).toBe('fulfilled');
      const row = await rowOf(a.id);
      expect(row.status).toBe('CANCELLED');
      const audit = await auditOf(a.id);
      expect(audit.map((e) => e.actor)).toEqual([row.cancelledBy]);
      if (row.cancelledBy === 'PATIENT') expect(codeOf(patient)).toBe('OK');
      else expect(['OK', 'INVALID_STATE']).toContain(codeOf(patient));
    });

    it('confirm × aprovar depois do prazo: aprovar nunca vale; um AppointmentEvent SYSTEM', async () => {
      const a = await makeCa328();
      ctx.clock.current = clinicInstant('2026-11-08 08:02');
      const [patient, approval] = await Promise.allSettled([
        cancelling.confirm(a.token),
        approving.approve(professionalId, a.id, {}),
      ]);
      expect(codeOf(patient)).toBe('OK');
      expect(['APPROVAL_EXPIRED', 'INVALID_STATE']).toContain(codeOf(approval));
      expect((await auditOf(a.id)).map((e) => e.actor)).toEqual(['SYSTEM']);
    });

    // Com o pedido aberto, confirm depois da aprovação é um T10 legítimo (RN-50): aí são
    // duas transições. Nunca há dois cancelamentos nem aprovação sobre cancelado.
    it('confirm × aprovar (pedido aberto): trilha encadeada, no máximo um cancelamento', async () => {
      for (const round of ROUNDS) {
        const a = await makeLinked({
          startAt: clinicInstant(`2026-11-1${round} 09:00`),
        });
        const events = capture();
        const [patient, approval] = await Promise.allSettled([
          cancelling.confirm(a.token),
          approving.approve(professionalId, a.id, {}),
        ]);
        const row = await rowOf(a.id);
        const trail = (await auditOf(a.id)).map(
          (e) => `${e.fromStatus}>${e.toStatus}`,
        );
        const outcome = [codeOf(patient), codeOf(approval)].join(',');
        const expected: Record<string, [string, string[]]> = {
          'OK,INVALID_STATE': ['CANCELLED', ['PENDING>CANCELLED']],
          'INVALID_STATE,OK': ['CONFIRMED', ['PENDING>CONFIRMED']],
          'OK,OK': ['CANCELLED', ['PENDING>CONFIRMED', 'CONFIRMED>CANCELLED']],
        };
        expect(Object.keys(expected)).toContain(outcome);
        expect([row.status, trail]).toEqual(expected[outcome]);
        expect(events.list()).toHaveLength(trail.length);
        events.restore();
      }
    });

    it('confirm × recusar: um vence, o outro INVALID_STATE, um AppointmentEvent', async () => {
      for (const round of ROUNDS) {
        const a = await makeLinked({
          startAt: clinicInstant(`2026-11-1${round} 09:00`),
        });
        const events = capture();
        const results = await Promise.allSettled([
          cancelling.confirm(a.token),
          rejecting.reject(professionalId, a.id, {}),
        ]);
        expect(results.map(codeOf).sort()).toEqual(['INVALID_STATE', 'OK']);
        expect((await rowOf(a.id)).status).toBe(
          results[0].status === 'fulfilled' ? 'CANCELLED' : 'REJECTED',
        );
        expect(await auditOf(a.id)).toHaveLength(1);
        expect(events.list()).toHaveLength(1);
        events.restore();
      }
    });

    it('confirm × cancelamento da dentista: um vence, o outro INVALID_STATE, um AppointmentEvent', async () => {
      for (const round of ROUNDS) {
        const a = await makeLinked({
          status: 'CONFIRMED',
          startAt: clinicInstant(`2026-11-1${round} 09:00`),
        });
        const events = capture();
        const results = await Promise.allSettled([
          cancelling.confirm(a.token),
          dentistCancelling.cancel(professionalId, a.id, {
            notifyPatient: true,
          }),
        ]);
        expect(results.map(codeOf).sort()).toEqual(['INVALID_STATE', 'OK']);
        expect((await rowOf(a.id)).cancelledBy).toBe(
          results[0].status === 'fulfilled' ? 'PATIENT' : 'DENTIST',
        );
        expect(await auditOf(a.id)).toHaveLength(1);
        expect(events.list()).toHaveLength(1);
        events.restore();
      }
    });
  });
});
