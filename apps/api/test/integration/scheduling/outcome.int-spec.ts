import { randomUUID } from 'node:crypto';
import type { AppointmentStatus } from '@prisma/client';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import type { AppointmentView } from '../../../src/scheduling/application/direct-booking.service';
import { MarkAppointmentOutcomeService } from '../../../src/scheduling/application/mark-appointment-outcome.service';
import { toAppointmentDto } from '../../../src/scheduling/http/presenters/appointment.presenter';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import { makeAppointment, seedProfessional } from '../../support/factories';

// Caso de uso real (T12) contra o Postgres de teste; agendamento seg 09/11 09:00–09:30 e
// "agora" no próprio início (09:00), salvo onde o teste diz outra coisa.
describe('Concluído / faltou (T12) — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let outcomes: MarkAppointmentOutcomeService;
  let professionalId: string;

  const start = clinicInstant('2026-11-09 09:00');

  /** Rejeição como valor: o teste afirma sobre o erro, não só que lançou. */
  const failureOf = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => null,
      (e: unknown) => e,
    );

  /** O DTO que o cliente recebe: o controller aplica o mesmo presenter ao retorno. */
  const asDto = (view: AppointmentView) =>
    toAppointmentDto(
      view.appointment,
      view.patient,
      view.procedureName,
      view.now,
    );

  const rowOf = (id: string) =>
    prisma.appointment.findUniqueOrThrow({ where: { id } });

  // Captura restaurada no afterEach: não vaza para o próximo teste se uma asserção falhar.
  let captured: ReturnType<typeof captureEvents> | null = null;
  const capture = () => (captured = captureEvents(ctx.app));

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(start) });
    prisma = ctx.prisma;
    outcomes = ctx.app.get(MarkAppointmentOutcomeService);
  });

  beforeEach(async () => {
    ctx.clock.current = start;
    await truncateAll(prisma);
    ({ professionalId } = await seedProfessional(prisma));
  });

  afterEach(() => {
    captured?.restore();
    captured = null;
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await ctx.app.close();
  });

  describe('[RN-36] concluído/faltou', () => {
    // CA-2.10: Dado um CONFIRMED que já começou, quando ela marca "faltou", então NO_SHOW;
    // antes do início, a ação não está disponível e a API recusa.
    it('[CA-2.10] agora 09:00 (= início); CONFIRMED 09:00 marcado "faltou" → NO_SHOW, closedAt null, um NO_SHOW na trilha, nenhum evento de domínio', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: start,
        status: 'CONFIRMED',
        contactName: 'Maria',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const view = await outcomes.noShow(professionalId, a.id);
      // Então: só o status muda (closedAt continua null: não é expurgável)
      const row = await rowOf(a.id);
      expect(row).toEqual({
        ...before,
        status: 'NO_SHOW',
        updatedAt: row.updatedAt,
      });
      expect(row.closedAt).toBeNull();
      // Então: um AppointmentEvent NO_SHOW
      const audit = await prisma.appointmentEvent.findMany();
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        appointmentId: a.id,
        type: 'NO_SHOW',
        actor: 'DENTIST',
        fromStatus: 'CONFIRMED',
        toStatus: 'NO_SHOW',
      });
      // Então: T12 não emite evento de domínio
      expect(events.list()).toEqual([]);
      // Então: resposta do caso de uso
      expect(asDto(view)).toMatchObject({
        id: a.id,
        status: 'NO_SHOW',
        closedAt: null,
        cancelledBy: null,
        cancelReason: null,
        allowedActions: [],
      });
    });

    it('[CA-2.10] agora 08:59 (1 min antes do início); "faltou" → OUTCOME_TOO_EARLY, nada muda e nenhum evento', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 08:59');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: start,
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando
      const err = await failureOf(outcomes.noShow(professionalId, a.id));
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('OUTCOME_TOO_EARLY');
      expect(await rowOf(a.id)).toEqual(before);
      expect(auditBefore).toBe(0);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(events.list()).toEqual([]);
    });

    it('agora 09:00 (= início); "concluído" → COMPLETED, closedAt null, um COMPLETED na trilha, nenhum evento de domínio', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: start,
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const view = await outcomes.complete(professionalId, a.id);
      // Então
      const row = await rowOf(a.id);
      expect(row).toEqual({
        ...before,
        status: 'COMPLETED',
        updatedAt: row.updatedAt,
      });
      const audit = await prisma.appointmentEvent.findMany();
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        appointmentId: a.id,
        type: 'COMPLETED',
        actor: 'DENTIST',
        fromStatus: 'CONFIRMED',
        toStatus: 'COMPLETED',
      });
      expect(events.list()).toEqual([]);
      expect(asDto(view)).toMatchObject({
        id: a.id,
        status: 'COMPLETED',
        closedAt: null,
        allowedActions: [],
      });
    });

    it('agora 08:59; "concluído" → OUTCOME_TOO_EARLY, nada muda', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 08:59');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: start,
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      // Quando
      const err = await failureOf(outcomes.complete(professionalId, a.id));
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('OUTCOME_TOO_EARLY');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    it('agora 10:30 (depois do fim); "faltou" → NO_SHOW', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 10:30');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: start,
        status: 'CONFIRMED',
      });
      // Quando
      await outcomes.noShow(professionalId, a.id);
      // Então
      expect((await rowOf(a.id)).status).toBe('NO_SHOW');
      expect(await prisma.appointmentEvent.count()).toBe(1);
    });

    it('NO_SHOW → "concluído" → INVALID_STATE com currentStatus NO_SHOW, inalterado e sem AppointmentEvent novo', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: start,
        status: 'CONFIRMED',
      });
      await outcomes.noShow(professionalId, a.id);
      const before = await rowOf(a.id);
      const auditBefore = await prisma.appointmentEvent.count();
      // Quando
      const err = await failureOf(outcomes.complete(professionalId, a.id));
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('INVALID_STATE');
      expect((err as DomainError).details).toEqual({
        currentStatus: 'NO_SHOW',
      });
      expect(await rowOf(a.id)).toEqual(before);
      expect(auditBefore).toBe(1);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
    });

    it.each<[AppointmentStatus, 'complete' | 'noShow']>([
      ['COMPLETED', 'noShow'],
      ['COMPLETED', 'complete'],
      ['NO_SHOW', 'noShow'],
      ['CANCELLED', 'complete'],
      ['CANCELLED', 'noShow'],
    ])(
      '%s → %s → INVALID_STATE com currentStatus, inalterado e sem evento',
      async (status, action) => {
        // Dado
        const a = await makeAppointment(prisma, {
          professionalId,
          startAt: start,
          status,
        });
        const before = await rowOf(a.id);
        const events = capture();
        // Quando
        const err = await failureOf(outcomes[action](professionalId, a.id));
        // Então
        expect(err).toBeInstanceOf(DomainError);
        expect((err as DomainError).code).toBe('INVALID_STATE');
        expect((err as DomainError).details).toEqual({ currentStatus: status });
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
        expect(events.list()).toEqual([]);
      },
    );

    // Status antes do tempo: CANCELLED futuro é INVALID_STATE, não OUTCOME_TOO_EARLY.
    it('agora 08:00; CANCELLED 09:00 → "faltou" → INVALID_STATE (status vem antes do tempo)', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 08:00');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: start,
        status: 'CANCELLED',
      });
      // Quando
      const err = await failureOf(outcomes.noShow(professionalId, a.id));
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('INVALID_STATE');
      expect((err as DomainError).details).toEqual({
        currentStatus: 'CANCELLED',
      });
    });

    it.each<'complete' | 'noShow'>(['complete', 'noShow'])(
      '%s de id inexistente → NOT_FOUND',
      async (action) => {
        const err = await failureOf(
          outcomes[action](professionalId, randomUUID()),
        );
        expect(err).toBeInstanceOf(DomainError);
        expect((err as DomainError).code).toBe('NOT_FOUND');
        expect(await prisma.appointmentEvent.count()).toBe(0);
      },
    );

    it.each<'complete' | 'noShow'>(['complete', 'noShow'])(
      '%s de agendamento de outra profissional → NOT_FOUND, inalterado',
      async (action) => {
        // Dado
        const other = await prisma.professional.create({
          data: { name: 'Outra Profissional' },
        });
        const a = await makeAppointment(prisma, {
          professionalId: other.id,
          startAt: start,
          status: 'CONFIRMED',
        });
        const before = await rowOf(a.id);
        // Quando
        const err = await failureOf(outcomes[action](professionalId, a.id));
        // Então
        expect(err).toBeInstanceOf(DomainError);
        expect((err as DomainError).code).toBe('NOT_FOUND');
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
      },
    );
  });
});
