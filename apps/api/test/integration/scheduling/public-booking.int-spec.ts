import { randomUUID } from 'node:crypto';
import type { PublicBookingRequest } from '@sistema-agendamento/shared-types';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { PublicBookingService } from '../../../src/scheduling/application/public-booking.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { createTestApp, type TestApp } from '../../support/app';
import { BASE_NOW, clinicInstant } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makePatient,
  makeService,
  seedProfessional,
} from '../../support/factories';
import { makePublicBookingBody } from '../../support/public-booking';

// Caso de uso real (T1) contra o Postgres de teste; "agora" = domingo 01/11 12:00.
describe('Pedido público (T1) — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let booking: PublicBookingService;
  let professionalId: string;
  let captured: ReturnType<typeof captureEvents>;

  const body = (local: string, patch: Partial<PublicBookingRequest> = {}) =>
    makePublicBookingBody({
      startAt: clinicInstant(local).toISOString(),
      ...patch,
    });
  /** `async` para o throw síncrono do esqueleto virar rejeição. */
  const create = async (input: PublicBookingRequest) => booking.create(input);
  const codeOf = (r: PromiseSettledResult<unknown>) => {
    if (r.status === 'fulfilled') return 'OK';
    const reason: unknown = r.reason;
    return reason instanceof DomainError ? reason.code : String(reason);
  };
  const failureOf = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => null,
      (e: unknown) => e,
    );
  const requested = () =>
    captured.list().filter((e) => e.name === AppointmentEvents.Requested);

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.prisma;
    booking = ctx.app.get(PublicBookingService);
  });

  beforeEach(async () => {
    ctx.clock.current = BASE_NOW;
    await truncateAll(prisma);
    ({ professionalId } = await seedProfessional(prisma));
    captured = captureEvents(ctx.app);
  });

  afterEach(() => captured.restore());

  afterAll(async () => {
    await truncateAll(prisma);
    await ctx.app.close();
  });

  describe('[RN-19] concorrência no mesmo horário', () => {
    // CA-3.5: Dado dois envios simultâneos para o mesmo horário com chaves de idempotência
    // diferentes, então exatamente um vira PENDING e o outro recebe 409.
    it('[CA-3.5] um vira PENDING, o outro SLOT_UNAVAILABLE sem details; uma linha, um evento', async () => {
      const results = await Promise.allSettled([
        create(body('2026-11-09 10:00', { phone: '(31) 98888-3001' })),
        create(body('2026-11-09 10:00', { phone: '(31) 98888-3002' })),
      ]);
      expect(results.map(codeOf).sort()).toEqual(['OK', 'SLOT_UNAVAILABLE']);
      const loser = results.find((r) => r.status === 'rejected');
      expect((loser!.reason as DomainError).details).toBeUndefined();
      expect(await prisma.appointment.count()).toBe(1);
      expect(await prisma.patient.count()).toBe(1);
      expect(await prisma.appointmentEvent.count()).toBe(1);
      expect(requested()).toHaveLength(1);
    });

    it('gravação fora do lock que ocupa o horário (constraint) → SLOT_UNAVAILABLE', async () => {
      const patient = await makePatient(prisma);
      let pending: Promise<unknown> | undefined;
      await prisma.$transaction(
        async (tx) => {
          await tx.appointment.create({
            data: {
              professionalId,
              patientId: patient.id,
              source: 'DENTIST',
              contactName: 'Outro',
              startAt: clinicInstant('2026-11-09 10:00'),
              endAt: clinicInstant('2026-11-09 10:30'),
              status: 'CONFIRMED',
              createdAt: BASE_NOW,
            },
          });
          // Ainda não commitada: a busca não a vê; o INSERT espera na constraint.
          pending = failureOf(create(body('2026-11-09 10:00')));
          await new Promise((r) => setTimeout(r, 1000));
        },
        { timeout: 10_000 },
      );
      const error = await pending;
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe('SLOT_UNAVAILABLE');
      expect(await prisma.appointment.count()).toBe(1);
      expect(await prisma.patient.count()).toBe(1);
    });
  });

  describe('[RN-17] idempotência sob concorrência (arquitetura 2.7)', () => {
    // CA-3.6: mesma idempotencyKey → mesma resposta e um só agendamento.
    it('[CA-3.6] dois retries simultâneos com a mesma chave → mesma resposta, uma linha, um aviso', async () => {
      const input = body('2026-11-09 10:00');
      const [a, b] = await Promise.all([create(input), create(input)]);
      expect(b).toEqual(a);
      expect(await prisma.appointment.count()).toBe(1);
      expect(await prisma.appointmentEvent.count()).toBe(1);
      expect(requested()).toHaveLength(1);
    });

    it('[CA-3.6] a repetição devolve o original mesmo com o horário já passado e o procedimento desativado', async () => {
      const service = await makeService(prisma, {
        professionalId,
        durationMinutes: 60,
      });
      const input = body('2026-11-09 09:00', { serviceId: service.id });
      const first = await create(input);
      await prisma.service.update({
        where: { id: service.id },
        data: { active: false },
      });
      ctx.clock.current = clinicInstant('2026-11-09 12:00');
      expect(await create(input)).toEqual(first);
      expect(await prisma.appointment.count()).toBe(1);
    });

    it('chave gravada por outra transação no meio (P2002) → relê fora da tx e compara', async () => {
      const idempotencyKey = randomUUID();
      const patient = await makePatient(prisma);
      let pending: Promise<unknown> | undefined;
      await prisma.$transaction(
        async (tx) => {
          await tx.appointment.create({
            data: {
              professionalId,
              patientId: patient.id,
              source: 'PUBLIC',
              contactName: 'Outro',
              startAt: clinicInstant('2026-11-09 14:00'),
              endAt: clinicInstant('2026-11-09 14:30'),
              status: 'PENDING',
              createdAt: BASE_NOW,
              idempotencyKey,
            },
          });
          pending = failureOf(
            create(body('2026-11-09 10:00', { idempotencyKey })),
          );
          await new Promise((r) => setTimeout(r, 1000));
        },
        { timeout: 10_000 },
      );
      const error = await pending;
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await prisma.appointment.count()).toBe(1);
    });
  });

  describe('[RN-18] limite sob concorrência', () => {
    it('[CA-3.9] com 1 pendente, dois envios simultâneos em horários diferentes → só um passa', async () => {
      const patient = await makePatient(prisma, { phone: '+5531988887777' });
      await makeAppointment(prisma, {
        professionalId,
        patientId: patient.id,
        startAt: clinicInstant('2026-11-10 09:00'),
        status: 'PENDING',
      });
      const results = await Promise.allSettled([
        create(body('2026-11-09 10:00')),
        create(body('2026-11-09 14:00')),
      ]);
      expect(results.map(codeOf).sort()).toEqual(['BOOKING_NOT_ALLOWED', 'OK']);
      expect(
        await prisma.appointment.count({ where: { status: 'PENDING' } }),
      ).toBe(2);
    });
  });

  describe('[RN-15] deduplicação por telefone', () => {
    it('[CA-3.7] telefone novo em dois envios simultâneos → um Patient só, sem sobrescrita', async () => {
      const results = await Promise.allSettled([
        create(body('2026-11-09 10:00')),
        create(body('2026-11-09 14:00', { name: 'Mari' })),
      ]);
      expect(results.map(codeOf)).toEqual(['OK', 'OK']);
      expect(await prisma.patient.count()).toBe(1);
      expect(await prisma.appointment.count()).toBe(2);
    });
  });

  describe('[RN-19] instante fora do calendário suportado', () => {
    it.each(['9999-12-31T23:00:00-05:00', '0000-01-01T00:00:00Z'])(
      '%s → SLOT_UNAVAILABLE, nada criado',
      async (startAt) => {
        const error = await failureOf(
          create(makePublicBookingBody({ startAt })),
        );
        expect((error as DomainError).code).toBe('SLOT_UNAVAILABLE');
        expect(await prisma.appointment.count()).toBe(0);
      },
    );
  });
});
