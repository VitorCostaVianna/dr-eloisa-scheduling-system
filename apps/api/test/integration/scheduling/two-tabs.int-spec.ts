import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { CancelAppointmentService } from '../../../src/scheduling/application/cancel-appointment.service';
import { RescheduleAppointmentService } from '../../../src/scheduling/application/reschedule-appointment.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import { makeAppointment, seedProfessional } from '../../support/factories';

// Duas abas sobre o mesmo agendamento (T9 × T11); "agora" = segunda 09/11 08:00.
describe('Duas abas: remarcar × cancelar — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let rescheduling: RescheduleAppointmentService;
  let cancelling: CancelAppointmentService;
  let professionalId: string;

  const now = clinicInstant('2026-11-09 08:00');
  const iso = (local: string) => clinicInstant(local).toISOString();

  /** Rejeição como valor: o teste afirma sobre o erro, não só que lançou. */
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
      orderBy: { createdAt: 'asc' },
    });

  // Captura restaurada no afterEach: não vaza para o próximo teste se uma asserção falhar.
  let captured: ReturnType<typeof captureEvents> | null = null;
  const capture = () => (captured = captureEvents(ctx.app));

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    rescheduling = ctx.app.get(RescheduleAppointmentService);
    cancelling = ctx.app.get(CancelAppointmentService);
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

  describe('[RN-31] [RN-32] duas abas', () => {
    // CA-2.14: Dado duas abas abertas, quando uma move o agendamento e a outra tenta cancelar
    // o mesmo agendamento já movido, então a ação segue a regra (cancelamento de CONFIRMED é
    // válido); dado que uma aba cancelou, a outra tentando mover recebe 409 com o estado atual.
    it('[CA-2.14] aba 1 move 09:00 → 15:00; aba 2 cancela o já movido → CANCELLED às 15:00, trilha RESCHEDULED + CANCELLED', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      // Quando: aba 1
      await rescheduling.reschedule(professionalId, a.id, {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      // Quando: aba 2 (aberta antes da remarcação)
      await cancelling.cancel(professionalId, a.id, { notifyPatient: false });
      // Então
      const row = await rowOf(a.id);
      expect(row.status).toBe('CANCELLED');
      expect(row.cancelledBy).toBe('DENTIST');
      expect(row.cancelReason).toBe('DENTIST');
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 15:00'));
      expect(row.endAt).toEqual(clinicInstant('2026-11-09 15:30'));
      const audit = await auditOf(a.id);
      expect(audit.map((e) => e.type)).toEqual(['RESCHEDULED', 'CANCELLED']);
    });

    it('[CA-2.14] aba 1 cancela; aba 2 tenta mover → INVALID_STATE com currentStatus CANCELLED, horário inalterado, só o CANCELLED na trilha', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      // Quando: aba 1
      await cancelling.cancel(professionalId, a.id, { notifyPatient: false });
      const afterCancel = await rowOf(a.id);
      const events = capture();
      // Quando: aba 2
      const err = await failureOf(
        rescheduling.reschedule(professionalId, a.id, {
          startAt: iso('2026-11-09 15:00'),
          durationMinutes: 30,
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('INVALID_STATE');
      expect((err as DomainError).details).toEqual({
        currentStatus: 'CANCELLED',
      });
      const row = await rowOf(a.id);
      expect(row).toEqual(afterCancel);
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 09:00'));
      expect(row.endAt).toEqual(clinicInstant('2026-11-09 09:30'));
      expect((await auditOf(a.id)).map((e) => e.type)).toEqual(['CANCELLED']);
      expect(events.list()).toEqual([]);
    });

    // Remarcar trava a linha (FOR UPDATE); cancelar é updateMany condicional sem lock. Em
    // qualquer ordem o cancelamento de CONFIRMED vale; o estado final tem de bater com a
    // trilha: nunca CANCELLED no horário "depois" sem o RESCHEDULED correspondente.
    it('[CA-2.14] concorrente: cancelar × mover 09:00 → 15:00 em paralelo → estado final coerente com a trilha', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const events = capture();
      // Quando
      const [cancelled, moved] = await Promise.allSettled([
        cancelling.cancel(professionalId, a.id, { notifyPatient: false }),
        rescheduling.reschedule(professionalId, a.id, {
          startAt: iso('2026-11-09 15:00'),
          durationMinutes: 30,
          notifyPatient: false,
        }),
      ]);
      // Então: o cancelamento de CONFIRMED vale em qualquer ordem
      expect(cancelled.status).toBe('fulfilled');
      const row = await rowOf(a.id);
      expect(row.status).toBe('CANCELLED');
      expect(row.cancelledBy).toBe('DENTIST');
      const audit = await auditOf(a.id);
      const types = audit.map((e) => e.type).sort();
      const emittedNames = events
        .list()
        .map((e) => e.name)
        .sort();
      if (moved.status === 'fulfilled') {
        // Remarcar antes: dois passos na trilha e o cancelado está no horário novo.
        expect(types).toEqual(['CANCELLED', 'RESCHEDULED']);
        const rescheduled = audit.find((e) => e.type === 'RESCHEDULED')!;
        expect(rescheduled.fromStartAt).toEqual(
          clinicInstant('2026-11-09 09:00'),
        );
        expect(rescheduled.toStartAt).toEqual(
          clinicInstant('2026-11-09 15:00'),
        );
        expect(row.startAt).toEqual(clinicInstant('2026-11-09 15:00'));
        expect(row.endAt).toEqual(clinicInstant('2026-11-09 15:30'));
        expect(emittedNames).toEqual(
          [AppointmentEvents.Cancelled, AppointmentEvents.Rescheduled].sort(),
        );
      } else {
        // Cancelar antes: remarcar recebe o estado atual e o horário fica o original.
        const err = moved.reason as unknown;
        expect(err).toBeInstanceOf(DomainError);
        expect((err as DomainError).code).toBe('INVALID_STATE');
        expect((err as DomainError).details).toEqual({
          currentStatus: 'CANCELLED',
        });
        expect(types).toEqual(['CANCELLED']);
        expect(row.startAt).toEqual(clinicInstant('2026-11-09 09:00'));
        expect(row.endAt).toEqual(clinicInstant('2026-11-09 09:30'));
        expect(emittedNames).toEqual([AppointmentEvents.Cancelled]);
      }
    });
  });
});
