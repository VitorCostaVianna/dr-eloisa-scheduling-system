import { randomUUID } from 'node:crypto';
import type { AppointmentStatus } from '@prisma/client';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { AvailabilityService } from '../../../src/scheduling/application/availability.service';
import { CancelAppointmentService } from '../../../src/scheduling/application/cancel-appointment.service';
import type { AppointmentView } from '../../../src/scheduling/application/direct-booking.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { toAppointmentDto } from '../../../src/scheduling/http/presenters/appointment.presenter';
import { createTestApp, type TestApp } from '../../support/app';
import { BASE_NOW, clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makeService,
  seedProfessional,
} from '../../support/factories';

// Caso de uso real (T11) contra o Postgres de teste; "agora" = domingo 01/11 12:00 (BASE_NOW).
describe('Cancelar pela dentista (T11) — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let cancelling: CancelAppointmentService;
  let availability: AvailabilityService;
  let professionalId: string;

  const now = BASE_NOW;
  const iso = (local: string) => clinicInstant(local).toISOString();

  /** Rejeição como valor: o teste afirma sobre o erro, não só que lançou. */
  const failureOf = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => null,
      (e: unknown) => e,
    );

  const cancelledEvents = (events: ReturnType<typeof captureEvents>) =>
    events.list().filter((e) => e.name === AppointmentEvents.Cancelled);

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

  /** Inícios oferecidos pelo motor da fatia 1 num dia, em ISO UTC. */
  const startsOn = async (date: string, serviceId: string) => {
    const res = await availability.getPublicAvailability({
      from: date,
      to: date,
      serviceId,
    });
    return res.days.find((d) => d.date === date)?.starts ?? [];
  };

  // RN-01 + RN-02 com 30 min: segunda 08:00–11:00 e 13:30–17:00.
  const MONDAY_30 = [
    '08:00',
    '08:30',
    '09:00',
    '09:30',
    '10:00',
    '10:30',
    '13:30',
    '14:00',
    '14:30',
    '15:00',
    '15:30',
    '16:00',
    '16:30',
  ].map((t) => iso(`2026-11-09 ${t}`));

  // Captura restaurada no afterEach: não vaza para o próximo teste se uma asserção falhar.
  let captured: ReturnType<typeof captureEvents> | null = null;
  const capture = () => (captured = captureEvents(ctx.app));

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    cancelling = ctx.app.get(CancelAppointmentService);
    availability = ctx.app.get(AvailabilityService);
  });

  beforeEach(async () => {
    ctx.clock.current = now;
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

  describe('[RN-32] cancelar pela dentista', () => {
    // CA-2.9: Dado um CONFIRMED futuro, quando ela cancela, então CANCELLED,
    // cancelledBy = DENTIST, cancelReason = DENTIST, closedAt preenchido, e o horário volta a
    // ficar livre no motor. Dado um CONFIRMED que já começou, cancelar é recusado.
    it('[CA-2.9] agora dom 01/11 12:00; CONFIRMED seg 09/11 09:00 (30 min) → CANCELLED pela dentista, closedAt = cancelledAt = agora, um CANCELLED na trilha, um appointment.cancelled, e o motor volta a oferecer 09:00', async () => {
      // Dado
      const service = await makeService(prisma, {
        professionalId,
        name: 'Limpeza',
        durationMinutes: 30,
      });
      const a = await makeAppointment(prisma, {
        professionalId,
        serviceId: service.id,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 30,
        status: 'CONFIRMED',
        contactName: 'Maria',
      });
      const before = await rowOf(a.id);
      // O motor não oferece 09:00 enquanto o agendamento ocupa o horário.
      expect(await startsOn('2026-11-09', service.id)).toEqual(
        MONDAY_30.filter((s) => s !== iso('2026-11-09 09:00')),
      );
      const events = capture();
      // Quando
      const view = await cancelling.cancel(professionalId, a.id, {
        notifyPatient: true,
      });
      // Então: agendamento
      const row = await rowOf(a.id);
      expect(row).toEqual({
        ...before,
        status: 'CANCELLED',
        cancelledBy: 'DENTIST',
        cancelReason: 'DENTIST',
        cancelledAt: now,
        closedAt: now,
        updatedAt: row.updatedAt,
      });
      // Então: um AppointmentEvent CANCELLED
      const audit = await prisma.appointmentEvent.findMany();
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        appointmentId: a.id,
        type: 'CANCELLED',
        actor: 'DENTIST',
        fromStatus: 'CONFIRMED',
        toStatus: 'CANCELLED',
      });
      // Então: um evento de domínio, sem dado pessoal; sem e-mail não há aviso (RN-37)
      const emitted = cancelledEvents(events);
      expect(emitted).toHaveLength(1);
      expect(emitted[0].payload).toEqual({
        appointmentId: a.id,
        auditEventId: audit[0].id,
        occurredAt: now.toISOString(),
        actor: 'DENTIST',
        reason: 'DENTIST',
        previousStatus: 'CONFIRMED',
        notifyPatient: false,
      });
      expect(JSON.stringify(emitted[0].payload)).not.toContain('Maria');
      // Então: resposta do caso de uso
      expect(asDto(view)).toMatchObject({
        id: a.id,
        status: 'CANCELLED',
        cancelledBy: 'DENTIST',
        cancelReason: 'DENTIST',
        closedAt: now.toISOString(),
        startAt: iso('2026-11-09 09:00'),
        endAt: iso('2026-11-09 09:30'),
        procedureName: 'Limpeza',
        allowedActions: [],
      });
      // Então: o horário volta a ficar livre no motor
      expect(await startsOn('2026-11-09', service.id)).toEqual(MONDAY_30);
    });

    it('[CA-2.9] agora seg 09/11 09:00 (= início); CONFIRMED 09:00 → ALREADY_STARTED, nada muda e nenhum evento', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 09:00');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando
      const err = await failureOf(
        cancelling.cancel(professionalId, a.id, { notifyPatient: true }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('ALREADY_STARTED');
      expect(await rowOf(a.id)).toEqual(before);
      expect(auditBefore).toBe(0);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(events.list()).toEqual([]);
    });

    it('agora 08:59; CONFIRMED 09:00 → cancelado (um minuto antes ainda é futuro)', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 08:59');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      // Quando
      await cancelling.cancel(professionalId, a.id, { notifyPatient: false });
      // Então
      const row = await rowOf(a.id);
      expect(row.status).toBe('CANCELLED');
      expect(row.closedAt).toEqual(clinicInstant('2026-11-09 08:59'));
      expect(row.cancelledAt).toEqual(clinicInstant('2026-11-09 08:59'));
      expect(await prisma.appointmentEvent.count()).toBe(1);
    });

    it.each<AppointmentStatus>(['CANCELLED', 'COMPLETED', 'NO_SHOW'])(
      '%s futuro → INVALID_STATE com currentStatus, inalterado e sem evento',
      async (status) => {
        // Dado
        const a = await makeAppointment(prisma, {
          professionalId,
          startAt: clinicInstant('2026-11-09 09:00'),
          status,
        });
        const before = await rowOf(a.id);
        const events = capture();
        // Quando
        const err = await failureOf(
          cancelling.cancel(professionalId, a.id, { notifyPatient: true }),
        );
        // Então
        expect(err).toBeInstanceOf(DomainError);
        expect((err as DomainError).code).toBe('INVALID_STATE');
        expect((err as DomainError).details).toEqual({ currentStatus: status });
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
        expect(events.list()).toEqual([]);
      },
    );

    // CA-2.21 (status antes do tempo): COMPLETED que já passou é INVALID_STATE, não ALREADY_STARTED.
    it('agora seg 09/11 10:00; COMPLETED 09:00 → INVALID_STATE com currentStatus COMPLETED', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 10:00');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'COMPLETED',
      });
      const before = await rowOf(a.id);
      // Quando
      const err = await failureOf(
        cancelling.cancel(professionalId, a.id, { notifyPatient: false }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('INVALID_STATE');
      expect((err as DomainError).details).toEqual({
        currentStatus: 'COMPLETED',
      });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    it('id inexistente → NOT_FOUND, sem evento', async () => {
      const events = capture();
      const err = await failureOf(
        cancelling.cancel(professionalId, randomUUID(), {
          notifyPatient: true,
        }),
      );
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('NOT_FOUND');
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    it('agendamento de outra profissional → NOT_FOUND, inalterado', async () => {
      // Dado
      const other = await prisma.professional.create({
        data: { name: 'Outra Profissional' },
      });
      const a = await makeAppointment(prisma, {
        professionalId: other.id,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      // Quando
      const err = await failureOf(
        cancelling.cancel(professionalId, a.id, { notifyPatient: true }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('NOT_FOUND');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });
  });

  describe('[RN-37] avisar o paciente é o padrão', () => {
    // notifyPatient do evento = caixa marcada && e-mail no agendamento.
    it.each([
      ['maria@x.com', true, true],
      ['maria@x.com', false, false],
      [null, true, false],
      [null, false, false],
    ])(
      'contactEmail %p e caixa %p → notifyPatient %p; e-mail nunca no payload',
      async (contactEmail, notifyPatient, expected) => {
        // Dado
        const a = await makeAppointment(prisma, {
          professionalId,
          startAt: clinicInstant('2026-11-09 09:00'),
          status: 'CONFIRMED',
          contactEmail,
        });
        const events = capture();
        // Quando
        await cancelling.cancel(professionalId, a.id, { notifyPatient });
        // Então
        const emitted = cancelledEvents(events);
        expect(emitted).toHaveLength(1);
        expect(emitted[0].payload).toMatchObject({ notifyPatient: expected });
        expect(JSON.stringify(emitted)).not.toContain('maria@x.com');
      },
    );
  });
});
