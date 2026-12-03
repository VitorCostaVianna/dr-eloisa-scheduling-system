import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTestApp, loginAsDentist, type TestApp } from '../../support/app';
import { BASE_NOW, clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import {
  makeAppointment,
  makePatient,
  makeService,
  seedProfessional,
} from '../../support/factories';

// Cancelar (T11), concluído/faltou (T12) e detalhe pela API; "agora" = domingo 01/11 12:00
// (BASE_NOW), salvo onde o teste diz outra coisa.
describe('Ações sobre o agendamento (e2e)', () => {
  let ctx: TestApp;
  let professionalId: string;
  let cookie: string[];

  const now = BASE_NOW;
  const iso = (local: string) => clinicInstant(local).toISOString();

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

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  const http = () => request(ctx.app.getHttpServer());
  const cancel = (id: string, body: object) =>
    http().post(`/appointments/${id}/cancel`).set('Cookie', cookie).send(body);
  const complete = (id: string, body: object = {}) =>
    http()
      .post(`/appointments/${id}/complete`)
      .set('Cookie', cookie)
      .send(body);
  const noShow = (id: string, body: object = {}) =>
    http().post(`/appointments/${id}/no-show`).set('Cookie', cookie).send(body);
  const detail = (id: string) =>
    http().get(`/appointments/${id}`).set('Cookie', cookie);
  const reschedule = (id: string, body: object) =>
    http()
      .patch(`/appointments/${id}/schedule`)
      .set('Cookie', cookie)
      .send(body);
  const rowOf = (id: string) =>
    ctx.prisma.appointment.findUniqueOrThrow({ where: { id } });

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

  describe('[RN-32] cancelar pela dentista', () => {
    // CA-2.9: Dado um CONFIRMED futuro, quando ela cancela, então CANCELLED,
    // cancelledBy = DENTIST, cancelReason = DENTIST, closedAt preenchido, e o horário volta a
    // ficar livre no motor. Dado um CONFIRMED que já começou, cancelar é recusado.
    it('[CA-2.9] POST cancel de CONFIRMED seg 09/11 09:00 → 200 CANCELLED pela dentista; depois GET /public/availability de 09/11 oferece 09:00', async () => {
      // Dado
      const serviceName = `Limpeza ${randomUUID().slice(0, 8)}`;
      const service = await makeService(ctx.prisma, {
        professionalId,
        name: serviceName,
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
      const availability = () =>
        http().get(
          `/public/availability?from=2026-11-09&to=2026-11-09&serviceId=${service.id}`,
        );
      const occupied = await availability();
      expect(occupied.status).toBe(200);
      expect(occupied.body.days[0].starts).not.toContain(
        iso('2026-11-09 09:00'),
      );
      // Quando
      const res = await cancel(a.id, { notifyPatient: true });
      // Então
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: a.id,
        status: 'CANCELLED',
        source: 'DENTIST',
        startAt: iso('2026-11-09 09:00'),
        endAt: iso('2026-11-09 09:30'),
        serviceId: service.id,
        procedureName: serviceName,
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
        cancelledBy: 'DENTIST',
        cancelReason: 'DENTIST',
        closedAt: now.toISOString(),
        allowedActions: [],
      });
      expect(res.body).not.toHaveProperty('cancellationToken');
      const row = await rowOf(a.id);
      expect(row.cancelledAt).toEqual(now);
      expect(row.closedAt).toEqual(now);
      const audit = await ctx.prisma.appointmentEvent.findMany();
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        appointmentId: a.id,
        type: 'CANCELLED',
        actor: 'DENTIST',
        toStatus: 'CANCELLED',
      });
      // Então: o horário volta a ficar livre no motor
      const freed = await availability();
      expect(freed.status).toBe(200);
      expect(freed.body.days).toEqual([
        { date: '2026-11-09', starts: MONDAY_30 },
      ]);
    });

    it('[CA-2.9] agora seg 09/11 09:00; cancelar CONFIRMED que começou às 09:00 → 422 ALREADY_STARTED, inalterado', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 09:00');
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      // Quando
      const res = await cancel(a.id, { notifyPatient: true });
      // Então
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('ALREADY_STARTED');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    it('cancelar COMPLETED → 409 INVALID_STATE com details.currentStatus COMPLETED, inalterado', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 10:00');
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'COMPLETED',
      });
      const before = await rowOf(a.id);
      // Quando
      const res = await cancel(a.id, { notifyPatient: false });
      // Então
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE');
      expect(res.body.details).toEqual({ currentStatus: 'COMPLETED' });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    it.each([
      ['ausente', {}],
      ['string "true"', { notifyPatient: 'true' }],
      ['número 1', { notifyPatient: 1 }],
      ['null', { notifyPatient: null }],
    ])(
      'notifyPatient %s → 400 VALIDATION_FAILED só com notifyPatient, inalterado',
      async (_label, body) => {
        // Dado
        const a = await makeAppointment(ctx.prisma, {
          professionalId,
          startAt: clinicInstant('2026-11-09 09:00'),
          status: 'CONFIRMED',
        });
        const before = await rowOf(a.id);
        // Quando
        const res = await cancel(a.id, body);
        // Então
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details.fields).toEqual(['notifyPatient']);
        expect(await rowOf(a.id)).toEqual(before);
        expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
      },
    );

    // professionalId nunca vem do cliente; status também não (forbidNonWhitelisted).
    it.each([
      ['professionalId', '00000000-0000-4000-8000-000000000000'],
      ['status', 'COMPLETED'],
    ])(
      'corpo com %s → 400 VALIDATION_FAILED só com esse campo, inalterado',
      async (field, value) => {
        const a = await makeAppointment(ctx.prisma, {
          professionalId,
          startAt: clinicInstant('2026-11-09 09:00'),
          status: 'CONFIRMED',
        });
        const before = await rowOf(a.id);
        const res = await cancel(a.id, {
          notifyPatient: false,
          [field]: value,
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details.fields).toEqual([field]);
        expect(await rowOf(a.id)).toEqual(before);
        expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
      },
    );

    it('id inexistente → 404 NOT_FOUND', async () => {
      const res = await cancel(randomUUID(), { notifyPatient: false });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    });

    it('id malformado → 400, nunca 500', async () => {
      const res = await cancel('nao-e-um-uuid', { notifyPatient: false });
      expect(res.status).toBe(400);
    });
  });

  describe('[RN-36] concluído/faltou', () => {
    // CA-2.10: Dado um CONFIRMED que já começou, quando ela marca "faltou", então NO_SHOW;
    // antes do início, a ação não está disponível e a API recusa.
    it('[CA-2.10] CONFIRMED seg 09/11 09:00; agora 08:59 → no-show 422 OUTCOME_TOO_EARLY; agora 09:00 → 200 NO_SHOW', async () => {
      // Dado
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      ctx.clock.current = clinicInstant('2026-11-09 08:59');
      // Quando: antes do início
      const early = await noShow(a.id);
      // Então
      expect(early.status).toBe(422);
      expect(early.body.code).toBe('OUTCOME_TOO_EARLY');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);

      // Quando: no início
      ctx.clock.current = clinicInstant('2026-11-09 09:00');
      const res = await noShow(a.id);
      // Então
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: a.id,
        status: 'NO_SHOW',
        closedAt: null,
        cancelledBy: null,
        cancelReason: null,
        allowedActions: [],
      });
      expect((await rowOf(a.id)).status).toBe('NO_SHOW');
      const audit = await ctx.prisma.appointmentEvent.findMany();
      expect(audit.map((e) => e.type)).toEqual(['NO_SHOW']);
    });

    it('CONFIRMED 09:00; agora 08:59 → complete 422 OUTCOME_TOO_EARLY; agora 09:00 → 200 COMPLETED', async () => {
      // Dado
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      ctx.clock.current = clinicInstant('2026-11-09 08:59');
      // Quando / Então: antes do início
      const early = await complete(a.id);
      expect(early.status).toBe(422);
      expect(early.body.code).toBe('OUTCOME_TOO_EARLY');
      // Quando / Então: no início
      ctx.clock.current = clinicInstant('2026-11-09 09:00');
      const res = await complete(a.id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: a.id,
        status: 'COMPLETED',
        closedAt: null,
        allowedActions: [],
      });
      const audit = await ctx.prisma.appointmentEvent.findMany();
      expect(audit.map((e) => e.type)).toEqual(['COMPLETED']);
    });

    it('NO_SHOW → complete → 409 INVALID_STATE com details.currentStatus NO_SHOW, inalterado', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 10:00');
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'NO_SHOW',
      });
      const before = await rowOf(a.id);
      // Quando
      const res = await complete(a.id);
      // Então
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE');
      expect(res.body.details).toEqual({ currentStatus: 'NO_SHOW' });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    // Corpo vazio por contrato: qualquer chave (inclusive professionalId/status) → 400.
    it.each([
      ['complete', 'professionalId', '00000000-0000-4000-8000-000000000000'],
      ['complete', 'status', 'NO_SHOW'],
      ['no-show', 'professionalId', '00000000-0000-4000-8000-000000000000'],
      ['no-show', 'status', 'COMPLETED'],
    ])(
      '%s com corpo { %s } → 400 VALIDATION_FAILED só com esse campo, inalterado',
      async (action, field, value) => {
        // Dado
        ctx.clock.current = clinicInstant('2026-11-09 10:00');
        const a = await makeAppointment(ctx.prisma, {
          professionalId,
          startAt: clinicInstant('2026-11-09 09:00'),
          status: 'CONFIRMED',
        });
        const before = await rowOf(a.id);
        // Quando
        const body = { [field]: value };
        const res =
          action === 'complete'
            ? await complete(a.id, body)
            : await noShow(a.id, body);
        // Então
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details.fields).toEqual([field]);
        expect(await rowOf(a.id)).toEqual(before);
        expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
      },
    );

    it.each(['complete', 'no-show'])(
      '%s de id inexistente → 404; id malformado → 400',
      async (action) => {
        const send = (id: string) =>
          action === 'complete' ? complete(id) : noShow(id);
        const missing = await send(randomUUID());
        expect(missing.status).toBe(404);
        expect(missing.body.code).toBe('NOT_FOUND');
        const malformed = await send('nao-e-um-uuid');
        expect(malformed.status).toBe(400);
      },
    );
  });

  describe('[RN-31] [RN-32] duas abas', () => {
    // CA-2.14: Dado duas abas abertas, quando uma move o agendamento e a outra tenta cancelar
    // o mesmo agendamento já movido, então a ação segue a regra (cancelamento de CONFIRMED é
    // válido); dado que uma aba cancelou, a outra tentando mover recebe 409 com o estado atual.
    it('[CA-2.14] cancelar e depois PATCH …/schedule → 409 INVALID_STATE com details.currentStatus CANCELLED, horário inalterado', async () => {
      // Dado
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      // Quando: aba 1
      const cancelled = await cancel(a.id, { notifyPatient: false });
      expect(cancelled.status).toBe(200);
      const afterCancel = await rowOf(a.id);
      // Quando: aba 2
      const res = await reschedule(a.id, {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      // Então
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE');
      expect(res.body.details).toEqual({ currentStatus: 'CANCELLED' });
      expect(await rowOf(a.id)).toEqual(afterCancel);
      expect(afterCancel.startAt).toEqual(clinicInstant('2026-11-09 09:00'));
    });

    it('[CA-2.14] mover 09:00 → 15:00 e depois cancelar → 200 CANCELLED às 15:00', async () => {
      // Dado
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      // Quando
      const moved = await reschedule(a.id, {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      const res = await cancel(a.id, { notifyPatient: false });
      // Então
      expect(moved.status).toBe(200);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'CANCELLED',
        startAt: iso('2026-11-09 15:00'),
        endAt: iso('2026-11-09 15:30'),
      });
    });
  });

  // Detalhe: qualquer status; sinal "dados diferentes do cadastro" pela Decisão 6.
  describe('[RN-15] detalhe do agendamento', () => {
    it('GET /appointments/:id → 200 AppointmentDto com patient e patientDiffers', async () => {
      // Dado
      const serviceName = `Clareamento ${randomUUID().slice(0, 8)}`;
      const service = await makeService(ctx.prisma, {
        professionalId,
        name: serviceName,
        durationMinutes: 60,
      });
      const patient = await makePatient(ctx.prisma, {
        phone: '+5511988887777',
        name: 'José da Silva',
        email: 'jose@cadastro.com',
      });
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        patientId: patient.id,
        serviceId: service.id,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 60,
        status: 'CONFIRMED',
        contactName: 'José Souza',
        contactEmail: 'outro@x.com',
        notes: 'Trazer exame',
      });
      const row = await rowOf(a.id);
      // Quando
      const res = await detail(a.id);
      // Então
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: a.id,
        status: 'CONFIRMED',
        source: 'DENTIST',
        startAt: iso('2026-11-09 09:00'),
        endAt: iso('2026-11-09 10:00'),
        serviceId: service.id,
        procedureName: serviceName,
        contactName: 'José Souza',
        contactEmail: 'outro@x.com',
        notes: 'Trazer exame',
        patient: {
          id: patient.id,
          name: 'José da Silva',
          phone: '+5511988887777',
          email: 'jose@cadastro.com',
        },
        patientDiffers: { name: true, email: true },
        confirmedAt: row.confirmedAt?.toISOString() ?? null,
        cancelledBy: null,
        cancelReason: null,
        closedAt: null,
        allowedActions: ['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT'],
      });
      expect(res.body).not.toHaveProperty('cancellationToken');
    });

    // Decisão 6: nome sem acento/caixa/espaços extras; e-mail trim + minúsculas; e-mail nulo
    // no agendamento não diverge; e-mail no agendamento com cadastro sem e-mail diverge.
    it.each([
      [
        'acento, caixa e espaços',
        { name: 'José da Silva', email: 'jose@x.com' },
        { name: '  jose   DA  silva ', email: ' JOSE@X.COM ' },
        { name: false, email: false },
      ],
      [
        'e-mail nulo no agendamento',
        { name: 'Maria', email: 'maria@x.com' },
        { name: 'Maria', email: null },
        { name: false, email: false },
      ],
      [
        'e-mail no agendamento, cadastro sem e-mail',
        { name: 'Maria', email: null },
        { name: 'Maria', email: 'maria@x.com' },
        { name: false, email: true },
      ],
      [
        'nome diferente',
        { name: 'Maria', email: null },
        { name: 'Mariana', email: null },
        { name: true, email: false },
      ],
    ])('patientDiffers: %s', async (_label, registered, contact, expected) => {
      // Dado
      const patient = await makePatient(ctx.prisma, registered);
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        patientId: patient.id,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
        contactName: contact.name,
        contactEmail: contact.email,
      });
      // Quando
      const res = await detail(a.id);
      // Então
      expect(res.status).toBe(200);
      expect(res.body.patientDiffers).toEqual(expected);
    });

    it.each(['CANCELLED', 'COMPLETED', 'NO_SHOW', 'CONFIRMED'] as const)(
      'detalhe de %s no passado → 200 com o status e sem ações',
      async (status) => {
        // Dado
        ctx.clock.current = clinicInstant('2026-11-09 10:00');
        const a = await makeAppointment(ctx.prisma, {
          professionalId,
          startAt: clinicInstant('2026-11-09 09:00'),
          status,
        });
        // Quando
        const res = await detail(a.id);
        // Então
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ id: a.id, status });
        expect(res.body.allowedActions).toEqual(
          status === 'CONFIRMED' ? ['COMPLETE', 'NO_SHOW'] : [],
        );
      },
    );

    it('detalhe não altera nada nem grava AppointmentEvent', async () => {
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      const res = await detail(a.id);
      expect(res.status).toBe(200);
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    it('id inexistente → 404 NOT_FOUND', async () => {
      const res = await detail(randomUUID());
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    });

    it('id malformado → 400, nunca 500', async () => {
      const res = await detail('nao-e-um-uuid');
      expect(res.status).toBe(400);
    });

    it('agendamento de outra profissional → 404 NOT_FOUND, sem dado dele na resposta', async () => {
      // Dado: outra profissional sem usuário (não interfere no forPublic)
      const other = await ctx.prisma.professional.create({
        data: { name: 'Outra Profissional' },
      });
      try {
        const a = await makeAppointment(ctx.prisma, {
          professionalId: other.id,
          startAt: clinicInstant('2026-11-09 09:00'),
          status: 'CONFIRMED',
          contactName: 'Paciente Alheio',
        });
        // Quando
        const res = await detail(a.id);
        // Então
        expect(res.status).toBe(404);
        expect(res.body.code).toBe('NOT_FOUND');
        expect(JSON.stringify(res.body)).not.toContain('Paciente Alheio');
      } finally {
        await ctx.prisma.appointment.deleteMany({
          where: { professionalId: other.id },
        });
        await ctx.prisma.professional.delete({ where: { id: other.id } });
      }
    });
  });
});
