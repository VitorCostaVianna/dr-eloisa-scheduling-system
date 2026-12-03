import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { createTestApp, loginAsDentist, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makeBlock,
  makePatient,
  makeService,
  seedProfessional,
} from '../../support/factories';

// Remarcar e redimensionar pela API (PATCH /appointments/:id/schedule); "agora" = segunda
// 09/11 08:00.
describe('Remarcar e redimensionar (e2e)', () => {
  let ctx: TestApp;
  let professionalId: string;
  let cookie: string[];

  const now = clinicInstant('2026-11-09 08:00');
  const iso = (local: string) => clinicInstant(local).toISOString();

  // Captura restaurada no afterEach: não vaza para o próximo teste se uma asserção falhar.
  let captured: ReturnType<typeof captureEvents> | null = null;
  const capture = () => (captured = captureEvents(ctx.app));

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    await truncateAll(ctx.prisma);
    ({ professionalId } = await seedProfessional(ctx.prisma));
    // Um login só: POST /auth/login limita a 5 por minuto (429).
    cookie = await loginAsDentist(ctx.app);
  });

  beforeEach(async () => {
    ctx.clock.current = now;
    // Não usa truncateAll: apagaria o usuário do cookie.
    await ctx.prisma.appointmentEvent.deleteMany();
    await ctx.prisma.appointment.deleteMany();
    await ctx.prisma.patient.deleteMany();
    await ctx.prisma.scheduleBlock.deleteMany();
    await ctx.prisma.holidayOverride.deleteMany();
  });

  afterEach(() => {
    captured?.restore();
    captured = null;
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  const http = () => request(ctx.app.getHttpServer());
  const reschedule = (id: string, body: object) =>
    http()
      .patch(`/appointments/${id}/schedule`)
      .set('Cookie', cookie)
      .send(body);
  const preview = (body: object) =>
    http().post('/appointments/preview').set('Cookie', cookie).send(body);
  const rowOf = (id: string) =>
    ctx.prisma.appointment.findUniqueOrThrow({ where: { id } });

  describe('[RN-31] remarcar e redimensionar', () => {
    // CA-2.6: Dado um CONFIRMED 09:00–09:30, quando ela o arrasta para 15:00, então ele fica
    // 15:00–15:30, continua CONFIRMED, e há exatamente um AppointmentEvent rescheduled com
    // início/fim de antes e depois. Dado que ela só estica para 15:00–16:15, então o evento é
    // o mesmo tipo rescheduled.
    it('[CA-2.6] PATCH 09:00–09:30 → 15:00 → 200 com AppointmentDto 15:00–15:30 CONFIRMED; esticar para 75 min → 200 15:00–16:15', async () => {
      // Dado
      const service = await makeService(ctx.prisma, {
        professionalId,
        name: 'Limpeza Remarcação',
        durationMinutes: 30,
      });
      const patient = await makePatient(ctx.prisma, {
        phone: '+5511988887777',
        name: 'Maria',
      });
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        patientId: patient.id,
        serviceId: service.id,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 30,
        status: 'CONFIRMED',
        contactName: 'Maria',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const moved = await reschedule(a.id, {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 30,
        notifyPatient: true,
      });
      // Então
      expect(moved.status).toBe(200);
      expect(moved.body).toEqual({
        id: a.id,
        status: 'CONFIRMED',
        source: 'DENTIST',
        startAt: iso('2026-11-09 15:00'),
        endAt: iso('2026-11-09 15:30'),
        serviceId: service.id,
        procedureName: 'Limpeza Remarcação',
        contactName: 'Maria',
        contactEmail: null,
        notes: null,
        patient: {
          id: patient.id,
          name: 'Maria',
          phone: '+5511988887777',
          email: null,
        },
        patientDiffers: { name: false, email: false },
        confirmedAt: before.confirmedAt?.toISOString() ?? null,
        cancelledBy: null,
        cancelReason: null,
        closedAt: null,
        allowedActions: ['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT'],
      });
      expect(moved.body).not.toHaveProperty('cancellationToken');
      const audit = await ctx.prisma.appointmentEvent.findMany();
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        appointmentId: a.id,
        type: 'RESCHEDULED',
        actor: 'DENTIST',
        toStatus: 'CONFIRMED',
      });
      expect(audit[0].fromStartAt).toEqual(clinicInstant('2026-11-09 09:00'));
      expect(audit[0].fromEndAt).toEqual(clinicInstant('2026-11-09 09:30'));
      expect(audit[0].toStartAt).toEqual(clinicInstant('2026-11-09 15:00'));
      expect(audit[0].toEndAt).toEqual(clinicInstant('2026-11-09 15:30'));

      // Quando: só estica
      const stretched = await reschedule(a.id, {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 75,
        notifyPatient: true,
      });
      // Então
      expect(stretched.status).toBe(200);
      expect(stretched.body).toMatchObject({
        id: a.id,
        status: 'CONFIRMED',
        startAt: iso('2026-11-09 15:00'),
        endAt: iso('2026-11-09 16:15'),
      });
      const allAudit = await ctx.prisma.appointmentEvent.findMany();
      expect(allAudit.map((e) => e.type)).toEqual([
        'RESCHEDULED',
        'RESCHEDULED',
      ]);
      expect(
        events.list().filter((e) => e.name === AppointmentEvents.Rescheduled),
      ).toHaveLength(2);
    });

    // Foco da revisão, item 4 (Decisão 1): mesmos valores → 200 com o agendamento como está.
    it('mesmo início e duração → 200 com o agendamento inalterado, sem AppointmentEvent e sem evento', async () => {
      // Dado
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const res = await reschedule(a.id, {
        startAt: iso('2026-11-09 09:00'),
        durationMinutes: 30,
        notifyPatient: true,
      });
      // Então
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: a.id,
        status: 'CONFIRMED',
        startAt: iso('2026-11-09 09:00'),
        endAt: iso('2026-11-09 09:30'),
      });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    // Foco da revisão, item 4: a prévia de remarcação não lista o próprio agendamento.
    it('prévia 09:15–09:45 com excludeAppointmentId do próprio 09:00–09:30 → sem conflito', async () => {
      // Dado
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
        contactName: 'Ana',
      });
      // Quando
      const res = await preview({
        startAt: iso('2026-11-09 09:15'),
        durationMinutes: 30,
        excludeAppointmentId: a.id,
      });
      // Então
      expect(res.status).toBe(200);
      expect(res.body.conflicts).toEqual([]);
    });

    // Foco da revisão, item 1: duração fora da regra → 422, nunca 400/500.
    describe('duração (passos de 15, 15..480)', () => {
      it.each([0, 10, 25, 495, -15, 30.5])(
        'durationMinutes %p → 422 INVALID_DURATION, agendamento inalterado',
        async (durationMinutes) => {
          const a = await makeAppointment(ctx.prisma, {
            professionalId,
            startAt: clinicInstant('2026-11-09 09:00'),
            status: 'CONFIRMED',
          });
          const before = await rowOf(a.id);
          const res = await reschedule(a.id, {
            startAt: iso('2026-11-09 15:00'),
            durationMinutes,
            notifyPatient: false,
          });
          expect(res.status).toBe(422);
          expect(res.body.code).toBe('INVALID_DURATION');
          expect(await rowOf(a.id)).toEqual(before);
          expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
        },
      );

      it.each([
        [15, '2026-11-09 10:15'],
        [480, '2026-11-09 18:00'],
      ])('durationMinutes %p → 200', async (durationMinutes, end) => {
        const a = await makeAppointment(ctx.prisma, {
          professionalId,
          startAt: clinicInstant('2026-11-09 09:00'),
          status: 'CONFIRMED',
        });
        const res = await reschedule(a.id, {
          startAt: iso('2026-11-09 10:00'),
          durationMinutes,
          notifyPatient: false,
        });
        expect(res.status).toBe(200);
        expect(res.body.endAt).toBe(iso(end));
      });
    });

    it('id inexistente → 404 NOT_FOUND', async () => {
      const res = await reschedule(randomUUID(), {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    });

    it('id malformado → 400 (ParseUUIDPipe), nunca 500', async () => {
      const res = await reschedule('nao-e-um-uuid', {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      expect(res.status).toBe(400);
    });

    it('CANCELLED futuro → 409 INVALID_STATE com details.currentStatus, inalterado', async () => {
      // Dado
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 11:00'),
        status: 'CANCELLED',
      });
      const before = await rowOf(a.id);
      // Quando
      const res = await reschedule(a.id, {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      // Então
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE');
      expect(res.body.details).toEqual({ currentStatus: 'CANCELLED' });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    // professionalId nunca vem do cliente; status também não (forbidNonWhitelisted).
    it.each([
      ['professionalId', '00000000-0000-4000-8000-000000000000'],
      ['status', 'CANCELLED'],
    ])(
      'corpo com %s → 400 VALIDATION_FAILED só com esse campo, inalterado',
      async (field, value) => {
        const a = await makeAppointment(ctx.prisma, {
          professionalId,
          startAt: clinicInstant('2026-11-09 09:00'),
          status: 'CONFIRMED',
        });
        const before = await rowOf(a.id);
        const res = await reschedule(a.id, {
          startAt: iso('2026-11-09 15:00'),
          durationMinutes: 30,
          notifyPatient: false,
          [field]: value,
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details.fields).toEqual([field]);
        expect(await rowOf(a.id)).toEqual(before);
      },
    );
  });

  // Foco da revisão, item 6.
  describe('[RN-40] procedimento desativado na remarcação', () => {
    it('mantendo o serviceId desativado → 200; trocar para outro desativado ou inexistente → 422 PROCEDURE_INACTIVE', async () => {
      // Dado
      const inactiveName = `Desativado ${randomUUID().slice(0, 8)}`;
      const inactive = await makeService(ctx.prisma, {
        professionalId,
        name: inactiveName,
        durationMinutes: 30,
        active: false,
      });
      const otherInactive = await makeService(ctx.prisma, {
        professionalId,
        active: false,
      });
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        serviceId: inactive.id,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      // Quando: mantém (omitido)
      const kept = await reschedule(a.id, {
        startAt: iso('2026-11-09 14:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      // Então
      expect(kept.status).toBe(200);
      expect(kept.body.serviceId).toBe(inactive.id);
      expect(kept.body.procedureName).toBe(inactiveName);
      // Quando: troca para outro desativado / inexistente
      const before = await rowOf(a.id);
      for (const serviceId of [otherInactive.id, randomUUID()]) {
        const res = await reschedule(a.id, {
          startAt: iso('2026-11-09 15:00'),
          durationMinutes: 30,
          serviceId,
          notifyPatient: false,
        });
        expect(res.status).toBe(422);
        expect(res.body.code).toBe('PROCEDURE_INACTIVE');
      }
      expect(await rowOf(a.id)).toEqual(before);
    });
  });

  describe('[RN-33] nunca sobrepor', () => {
    // CA-2.7: Dado dois CONFIRMED 09:00–09:30 e 09:30–10:00, quando ela estica o primeiro para
    // 09:00–10:00, então 409 com o segundo; ela move o segundo para 10:00 e repete, e agora
    // funciona.
    it('[CA-2.7] esticar A sobre B → 409 APPOINTMENT_OVERLAP com B; B → 10:00; repetir → 200 09:00–10:00', async () => {
      // Dado
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
        contactName: 'Ana',
      });
      const b = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:30'),
        status: 'CONFIRMED',
        contactName: 'Bia',
        contactEmail: 'bia@x.com',
        notes: 'observacao-da-bia',
      });
      // Quando
      const conflict = await reschedule(a.id, {
        startAt: iso('2026-11-09 09:00'),
        durationMinutes: 60,
        notifyPatient: false,
      });
      // Então
      expect(conflict.status).toBe(409);
      expect(conflict.body.code).toBe('APPOINTMENT_OVERLAP');
      expect(conflict.body.details.conflicts[0].id).toBe(b.id);
      expect(conflict.body.details.conflicts).toEqual([
        {
          id: b.id,
          startAt: iso('2026-11-09 09:30'),
          endAt: iso('2026-11-09 10:00'),
          patientName: 'Bia',
          status: 'CONFIRMED',
        },
      ]);
      // Só horário e nome: nunca e-mail ou observação (CLAUDE.md §4.1).
      const serialized = JSON.stringify(conflict.body);
      for (const pii of ['bia@x.com', 'observacao-da-bia']) {
        expect(serialized).not.toContain(pii);
      }
      // Quando: move B e repete
      const movedB = await reschedule(b.id, {
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      const retried = await reschedule(a.id, {
        startAt: iso('2026-11-09 09:00'),
        durationMinutes: 60,
        notifyPatient: false,
      });
      // Então
      expect(movedB.status).toBe(200);
      expect(retried.status).toBe(200);
      expect(retried.body).toMatchObject({
        startAt: iso('2026-11-09 09:00'),
        endAt: iso('2026-11-09 10:00'),
      });
    });
  });

  describe('[RN-34] encaixe na remarcação', () => {
    it('mover para sábado 14/11 10:00 → 200', async () => {
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const res = await reschedule(a.id, {
        startAt: iso('2026-11-14 10:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        startAt: iso('2026-11-14 10:00'),
        endAt: iso('2026-11-14 10:30'),
        status: 'CONFIRMED',
      });
    });

    it('mover para dentro do bloqueio 14:00–16:00 → 200', async () => {
      await makeBlock(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 14:00'),
        endAt: clinicInstant('2026-11-09 16:00'),
        reason: 'Curso',
      });
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const res = await reschedule(a.id, {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      expect(res.status).toBe(200);
      expect(res.body.startAt).toBe(iso('2026-11-09 15:00'));
    });
  });

  describe('[RN-35] sem passado', () => {
    // CA-2.8: Dado um agendamento com início no passado, quando ela tenta movê-lo ou criar um
    // novo com início no passado (mesmo 1 minuto atrás), então 422 (RN-35).
    // (Parte "mover" aqui; "criar" está em appointments-create.e2e-spec.ts.)
    it('[CA-2.8] agora 10:00; mover CONFIRMED que começou às 09:30 → 422 ALREADY_STARTED, inalterado', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 10:00');
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:30'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      // Quando
      const res = await reschedule(a.id, {
        startAt: iso('2026-11-09 11:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      // Então
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('ALREADY_STARTED');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    it('[CA-2.8] agora 10:00; mover CONFIRMED 11:00 para 09:59 (1 min atrás) → 422 START_IN_PAST, inalterado', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 10:00');
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 11:00'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      // Quando
      const res = await reschedule(a.id, {
        startAt: iso('2026-11-09 09:59'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      // Então
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('START_IN_PAST');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });
  });
});
