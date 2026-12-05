import { randomUUID } from 'node:crypto';
import type { ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import { createTestApp, loginAsDentist, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import {
  makeAppointment,
  makePatient,
  makeService,
  seedProfessional,
} from '../../support/factories';
import { makePublicBookingBody } from '../../support/public-booking';

// Este arquivo passa do limite global por minuto; o rate limit tem testes próprios.
const noThrottle: ThrottlerStorage = {
  increment: () =>
    Promise.resolve({
      totalHits: 1,
      timeToExpire: 0,
      isBlocked: false,
      timeToBlockExpire: 0,
    }),
};

// Pedidos pendentes pela API; "agora" = segunda 02/11 08:00, salvo onde o teste diz outra.
describe('Decisões sobre pedidos (e2e)', () => {
  let ctx: TestApp;
  let professionalId: string;
  let cookie: string[];

  const now = clinicInstant('2026-11-02 08:00');
  const iso = (local: string) => clinicInstant(local).toISOString();

  beforeAll(async () => {
    ctx = await createTestApp({
      clock: new FixedClock(now),
      throttlerStorage: noThrottle,
    });
    await truncateAll(ctx.prisma);
    ({ professionalId } = await seedProfessional(ctx.prisma));
    cookie = await loginAsDentist(ctx.app);
  });

  beforeEach(async () => {
    ctx.clock.current = now;
    // Não usa truncateAll: apagaria o usuário do cookie.
    await ctx.prisma.notification.deleteMany();
    await ctx.prisma.appointmentEvent.deleteMany();
    await ctx.prisma.appointment.deleteMany();
    await ctx.prisma.patient.deleteMany();
    await ctx.prisma.scheduleBlock.deleteMany();
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  const http = () => request(ctx.app.getHttpServer());
  const get = (url: string) => http().get(url).set('Cookie', cookie);
  const post = (url: string, body: object = {}) =>
    http().post(url).set('Cookie', cookie).send(body);
  const patch = (url: string, body: object) =>
    http().patch(url).set('Cookie', cookie).send(body);
  const rowOf = (id: string) =>
    ctx.prisma.appointment.findUniqueOrThrow({ where: { id } });
  const patientRow = (id: string) =>
    ctx.prisma.patient.findUniqueOrThrow({ where: { id } });
  const startsOn = async (date: string) => {
    const res = await http()
      .get(`/public/availability?from=${date}&to=${date}`)
      .expect(200);
    const body = res.body as { days: { date: string; starts: string[] }[] };
    return body.days.find((d) => d.date === date)!.starts;
  };

  /** Pedido de segunda 09/11 09:00 (30 min), feito 02/11 07:00. */
  const makePending = (
    extra: Partial<Parameters<typeof makeAppointment>[1]> = {},
  ) =>
    makeAppointment(ctx.prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-09 09:00'),
      createdAt: clinicInstant('2026-11-02 07:00'),
      status: 'PENDING',
      source: 'PUBLIC',
      contactName: 'Maria',
      contactEmail: 'maria@x.com',
      cancellationToken: randomUUID().padEnd(43, 'p'),
      ...extra,
    });

  describe('[RN-15] cadastro e divergência', () => {
    // CA-3.7: Dado um telefone que já é paciente "Maria Silva" com e-mail a@x.com, quando
    // alguém pede com esse telefone, nome "Mari" e e-mail b@y.com, então o Patient
    // continua "Maria Silva"/a@x.com, o agendamento guarda "Mari"/b@y.com, e o painel
    // mostra o aviso de divergência com opção de atualizar o cadastro.
    it('[CA-3.7] pedido divergente aparece como differs; PATCH /patients/:id atualiza só o cadastro', async () => {
      const patient = await makePatient(ctx.prisma, {
        phone: '+5531988887777',
        name: 'Maria Silva',
        email: 'a@x.com',
      });
      const created = await http()
        .post('/public/appointments')
        .send(
          makePublicBookingBody({
            startAt: iso('2026-11-09 10:00'),
            phone: '(31) 98888-7777',
            name: 'Mari',
            email: 'b@y.com',
          }),
        );
      expect(created.status).toBe(201);
      const id = (created.body as { id: string }).id;
      expect(await patientRow(patient.id)).toMatchObject({
        name: 'Maria Silva',
        email: 'a@x.com',
      });
      const before = await rowOf(id);
      expect(before).toMatchObject({
        patientId: patient.id,
        contactName: 'Mari',
        contactEmail: 'b@y.com',
      });
      const list = await get('/appointments/pending');
      expect(list.status).toBe(200);
      expect(list.body[0].differs).toEqual({ name: true, email: true });
      const detail = await get(`/appointments/${id}`);
      expect(detail.body.patientDiffers).toEqual({ name: true, email: true });

      const res = await patch(`/patients/${patient.id}`, {
        name: '  Mari ',
        email: 'b@y.com',
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: patient.id,
        name: 'Mari',
        phone: '+5531988887777',
        email: 'b@y.com',
      });
      expect(await rowOf(id)).toEqual(before);
      const after = await get('/appointments/pending');
      expect(after.body[0].differs).toEqual({ name: false, email: false });
    });

    it.each<[string, object, object]>([
      ['só nome', { name: 'Mari' }, { name: 'Mari', email: 'a@x.com' }],
      ['email null', { email: null }, { name: 'Maria Silva', email: null }],
      ["email ''", { email: '' }, { name: 'Maria Silva', email: null }],
    ])('PATCH /patients/:id %s', async (_label, body, expected) => {
      const patient = await makePatient(ctx.prisma, {
        name: 'Maria Silva',
        email: 'a@x.com',
      });
      const res = await patch(`/patients/${patient.id}`, body);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject(expected);
      expect(await patientRow(patient.id)).toMatchObject(expected);
    });

    it.each<[string, object, string | null]>([
      ['phone', { name: 'Mari', phone: '+5531911112222' }, 'phone'],
      [
        'professionalId',
        { name: 'Mari', professionalId: randomUUID() },
        'professionalId',
      ],
      ['nome de 1 caractere após trim', { name: ' M ' }, 'name'],
      ['nome null', { name: null }, 'name'],
      ['e-mail inválido', { email: 'nao-e-email' }, 'email'],
      ['corpo vazio', {}, null],
    ])(
      'PATCH /patients/:id com %s → 400, cadastro intacto',
      async (_label, body, field) => {
        const patient = await makePatient(ctx.prisma, {
          name: 'Maria Silva',
          email: 'a@x.com',
        });
        const before = await patientRow(patient.id);
        const res = await patch(`/patients/${patient.id}`, body);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        if (field) expect(res.body.details.fields).toContain(field);
        expect(await patientRow(patient.id)).toEqual(before);
      },
    );

    it('PATCH /patients/:id inexistente → 404 NOT_FOUND', async () => {
      const res = await patch(`/patients/${randomUUID()}`, { name: 'Mari' });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    });
  });

  describe('[RN-23] lista de pedidos', () => {
    // CA-3.22: Dado o painel, então pedidos pendentes aparecem em destaque com contador no
    // menu, ordenados por início, cada um com o prazo ("cancela automaticamente em 5h" ou
    // "pedido em cima da hora — expira às 08:00").
    it('[CA-3.22] GET /appointments/pending ordenado, com prazo por tipo, sem telefone/observação/token; count igual', async () => {
      const name = `Limpeza ${randomUUID().slice(0, 8)}`;
      const service = await makeService(ctx.prisma, { professionalId, name });
      const patient = await makePatient(ctx.prisma, {
        name: 'Maria',
        email: 'maria@x.com',
      });
      const later = await makePending({
        patientId: patient.id,
        serviceId: service.id,
        notes: 'OBS-SECRETA',
      });
      const lastMinute = await makePending({
        startAt: clinicInstant('2026-11-03 08:00'),
        createdAt: now,
        patientId: patient.id,
        contactEmail: 'outra@x.com',
      });
      await makePending({
        startAt: clinicInstant('2026-11-03 07:00'),
        createdAt: clinicInstant('2026-11-01 06:00'),
      });
      await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 09:00'),
        status: 'CONFIRMED',
      });
      const res = await get('/appointments/pending');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        {
          id: lastMinute.id,
          startAt: iso('2026-11-03 08:00'),
          endAt: iso('2026-11-03 08:30'),
          createdAt: now.toISOString(),
          serviceId: null,
          procedureName: null,
          contactName: 'Maria',
          deadline: { kind: 'EXPIRES', at: iso('2026-11-03 08:00') },
          differs: { name: false, email: true },
        },
        {
          id: later.id,
          startAt: iso('2026-11-09 09:00'),
          endAt: iso('2026-11-09 09:30'),
          createdAt: iso('2026-11-02 07:00'),
          serviceId: service.id,
          procedureName: name,
          contactName: 'Maria',
          deadline: { kind: 'AUTO_CANCEL', at: iso('2026-11-08 09:00') },
          differs: { name: false, email: false },
        },
      ]);
      const count = await get('/appointments/pending/count');
      expect(count.status).toBe(200);
      expect(count.body).toEqual({ count: 2 });
    });

    it('[CA-3.22] GET /appointments/:id de pendente aberto oferece APPROVE, REJECT e EDIT_CONTACT', async () => {
      const a = await makePending();
      const res = await get(`/appointments/${a.id}`);
      expect(res.body.allowedActions).toEqual([
        'APPROVE',
        'REJECT',
        'EDIT_CONTACT',
      ]);
    });
  });

  describe('[RN-20] aprovar', () => {
    // CA-3.11: pedido sem procedimento aprovado com 60 min; seguinte ocupado → 409;
    // 105 min aceito.
    it('[CA-3.11] POST approve → 200 CONFIRMED; ocupado → 409 e continua PENDING; 105 min aceito', async () => {
      const service = await makeService(ctx.prisma, {
        professionalId,
        durationMinutes: 60,
      });
      const a = await makePending();
      const res = await post(`/appointments/${a.id}/approve`, {
        serviceId: service.id,
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: a.id,
        status: 'CONFIRMED',
        serviceId: service.id,
        endAt: iso('2026-11-09 10:00'),
        confirmedAt: now.toISOString(),
      });
      expect(res.body).not.toHaveProperty('cancellationToken');

      const b = await makePending({
        startAt: clinicInstant('2026-11-09 14:00'),
      });
      await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 14:30'),
        status: 'CONFIRMED',
      });
      const busy = await post(`/appointments/${b.id}/approve`, {
        serviceId: service.id,
      });
      expect(busy.status).toBe(409);
      expect(busy.body.code).toBe('APPOINTMENT_OVERLAP');
      expect((await rowOf(b.id)).status).toBe('PENDING');

      const c = await makePending({
        startAt: clinicInstant('2026-11-10 09:00'),
      });
      const long = await post(`/appointments/${c.id}/approve`, {
        durationMinutes: 105,
      });
      expect(long.status).toBe(200);
      expect(long.body.endAt).toBe(iso('2026-11-10 10:45'));
    });

    // CA-3.14: aprovar domingo 08/11 08:01 sem o job → 409 "pedido expirou".
    it('[CA-3.14] POST approve domingo 08:01 → 409 APPROVAL_EXPIRED { currentStatus: PENDING }', async () => {
      const a = await makePending({
        startAt: clinicInstant('2026-11-09 08:00'),
        createdAt: clinicInstant('2026-11-07 10:00'),
      });
      const before = await rowOf(a.id);
      ctx.clock.current = clinicInstant('2026-11-08 08:01');
      const res = await post(`/appointments/${a.id}/approve`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('APPROVAL_EXPIRED');
      expect(res.body.details).toEqual({ currentStatus: 'PENDING' });
      expect(await rowOf(a.id)).toEqual(before);
    });

    it.each<[string, object]>([
      ['professionalId', { professionalId: randomUUID() }],
      ['startAt', { startAt: '2026-11-09T13:00:00Z' }],
      ['status', { status: 'CONFIRMED' }],
      ['serviceId', { serviceId: null }],
      ['durationMinutes', { durationMinutes: '60' }],
    ])('POST approve com %s indevido → 400, nada muda', async (field, body) => {
      const a = await makePending();
      const before = await rowOf(a.id);
      const res = await post(`/appointments/${a.id}/approve`, body);
      expect(res.status).toBe(400);
      expect(res.body.details.fields).toEqual([field]);
      expect(await rowOf(a.id)).toEqual(before);
    });
  });

  describe('[RN-21] recusar', () => {
    // CA-3.12: recusa sem texto → REJECTED, closedAt, e o horário volta à disponibilidade.
    it('[CA-3.12] POST reject {} → 200 REJECTED, closedAt, 09/11 09:00 de volta na disponibilidade pública', async () => {
      const a = await makePending();
      const slot = iso('2026-11-09 09:00');
      expect(await startsOn('2026-11-09')).not.toContain(slot);
      const res = await post(`/appointments/${a.id}/reject`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'REJECTED',
        closedAt: now.toISOString(),
        allowedActions: [],
      });
      expect(await startsOn('2026-11-09')).toContain(slot);
    });

    // CA-3.26: Dado um PENDING 14:00–14:30, quando a dentista tenta marcar direto às 14:00,
    // então 409 citando o pendente; depois de recusá-lo, a mesma marcação funciona.
    it('[CA-3.26] marcar direto sobre pendente → 409 citando-o; depois de recusar → 201', async () => {
      const a = await makePending({
        startAt: clinicInstant('2026-11-09 14:00'),
      });
      const body = {
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 14:00'),
        name: 'Bia',
        phone: '(31) 98888-1111',
        notifyPatient: false,
      };
      const blocked = await post('/appointments', body);
      expect(blocked.status).toBe(409);
      expect(blocked.body.code).toBe('APPOINTMENT_OVERLAP');
      expect(blocked.body.details.conflicts).toEqual([
        {
          id: a.id,
          startAt: iso('2026-11-09 14:00'),
          endAt: iso('2026-11-09 14:30'),
          patientName: 'Maria',
          status: 'PENDING',
        },
      ]);
      expect((await post(`/appointments/${a.id}/reject`)).status).toBe(200);
      expect((await post('/appointments', body)).status).toBe(201);
    });

    // CA-3.27: recusa com justificativa "Agenda cheia nesse dia" e sugestão quarta 11/11
    // 09:00 → REJECTED com os dois gravados; 11/11 09:00 continua livre.
    it('[CA-3.27] justificativa + sugestão gravadas; 11/11 09:00 continua livre', async () => {
      const a = await makePending();
      const res = await post(`/appointments/${a.id}/reject`, {
        rejectionMessage: 'Agenda cheia nesse dia',
        suggestedStartAt: iso('2026-11-11 09:00'),
      });
      expect(res.status).toBe(200);
      const row = await rowOf(a.id);
      expect(row.status).toBe('REJECTED');
      expect(row.rejectionMessage).toBe('Agenda cheia nesse dia');
      expect(row.suggestedStartAt).toEqual(clinicInstant('2026-11-11 09:00'));
      expect(await startsOn('2026-11-11')).toContain(iso('2026-11-11 09:00'));
    });

    it('[CA-3.27] sugestão no passado → 422 START_IN_PAST, nada muda', async () => {
      const a = await makePending();
      const before = await rowOf(a.id);
      const res = await post(`/appointments/${a.id}/reject`, {
        suggestedStartAt: iso('2026-11-01 09:00'),
      });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('START_IN_PAST');
      expect(await rowOf(a.id)).toEqual(before);
    });

    it('[CA-3.27] justificativa com 501 caracteres → 400; com 500 e quebra de linha → 200', async () => {
      const a = await makePending();
      const before = await rowOf(a.id);
      const long = await post(`/appointments/${a.id}/reject`, {
        rejectionMessage: 'a'.repeat(501),
      });
      expect(long.status).toBe(400);
      expect(long.body.details.fields).toEqual(['rejectionMessage']);
      expect(await rowOf(a.id)).toEqual(before);
      const message = `${'a'.repeat(249)}\n${'b'.repeat(250)}`;
      const ok = await post(`/appointments/${a.id}/reject`, {
        rejectionMessage: message,
      });
      expect(ok.status).toBe(200);
      expect((await rowOf(a.id)).rejectionMessage).toBe(message);
    });

    it.each<[string, object]>([
      ['rejectionMessage', { rejectionMessage: 'a\u0000b' }],
      ['suggestedStartAt', { suggestedStartAt: '2026-11-11 09:00' }],
      ['professionalId', { professionalId: randomUUID() }],
    ])('POST reject com %s inválido → 400, nada muda', async (field, body) => {
      const a = await makePending();
      const before = await rowOf(a.id);
      const res = await post(`/appointments/${a.id}/reject`, body);
      expect(res.status).toBe(400);
      expect(res.body.details.fields).toEqual([field]);
      expect(await rowOf(a.id)).toEqual(before);
    });

    it('POST reject-batch → 200 { rejected, skipped }', async () => {
      const a = await makePending();
      const b = await makePending({
        startAt: clinicInstant('2026-11-10 09:00'),
        status: 'CONFIRMED',
      });
      const res = await post('/appointments/reject-batch', {
        ids: [a.id, b.id],
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        rejected: [a.id],
        skipped: [{ id: b.id, code: 'INVALID_STATE' }],
      });
    });

    it('POST reject-batch aceita 100 ids', async () => {
      const ids = Array.from({ length: 100 }, () => randomUUID());
      const res = await post('/appointments/reject-batch', { ids });
      expect(res.status).toBe(200);
      expect(res.body.rejected).toEqual([]);
      expect(res.body.skipped).toHaveLength(100);
    });

    it.each<[string, (id: string) => object]>([
      ['lista vazia', () => ({ ids: [] })],
      [
        '101 ids',
        () => ({ ids: Array.from({ length: 101 }, () => randomUUID()) }),
      ],
      ['id não uuid', (id) => ({ ids: [id, 'x'] })],
      ['justificativa', (id) => ({ ids: [id], rejectionMessage: 'x' })],
      ['professionalId', (id) => ({ ids: [id], professionalId: randomUUID() })],
    ])(
      'POST reject-batch com %s → 400, nada recusado',
      async (_label, body) => {
        const a = await makePending();
        const res = await post('/appointments/reject-batch', body(a.id));
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect((await rowOf(a.id)).status).toBe('PENDING');
      },
    );
  });

  describe('[RN-38] contato de pendente', () => {
    // CA-3.31: editar notes e contactEmail de um PENDING.
    it('[CA-3.31] PATCH contact → 200 PENDING, token rotacionado e mesmo prazo na lista', async () => {
      const a = await makePending();
      const token = (await rowOf(a.id)).cancellationToken;
      const listBefore = await get('/appointments/pending');
      expect(listBefore.status).toBe(200);
      const res = await patch(`/appointments/${a.id}/contact`, {
        notes: 'Trazer exame',
        contactEmail: 'novo@x.com',
      });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('PENDING');
      expect(res.body.allowedActions).toEqual([
        'APPROVE',
        'REJECT',
        'EDIT_CONTACT',
      ]);
      expect((await rowOf(a.id)).cancellationToken).not.toBe(token);
      const listAfter = await get('/appointments/pending');
      expect(listAfter.body[0].deadline).toEqual(listBefore.body[0].deadline);
    });

    it('PATCH contact com professionalId → 400', async () => {
      const a = await makePending();
      const res = await patch(`/appointments/${a.id}/contact`, {
        notes: 'x',
        professionalId: randomUUID(),
      });
      expect(res.status).toBe(400);
      expect(res.body.details.fields).toEqual(['professionalId']);
    });
  });

  describe('[RN-26] [RN-43] pedido vencido', () => {
    // CA-3.34: PENDING criado com mais de 24h, "agora" ≥ startAt − 24h, job sem rodar:
    // recusar/editar → 409 APPROVAL_EXPIRED; o bloqueio não o lista e ele continua PENDING.
    it('[CA-3.34] reject e contact → 409; prévia não lista; bloqueio criado; pedido segue PENDING', async () => {
      const a = await makePending({
        startAt: clinicInstant('2026-11-10 14:00'),
      });
      ctx.clock.current = clinicInstant('2026-11-09 15:00');
      const before = await rowOf(a.id);
      const responses = [
        await post(`/appointments/${a.id}/reject`),
        await patch(`/appointments/${a.id}/contact`, { notes: 'x' }),
      ];
      for (const res of responses) {
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('APPROVAL_EXPIRED');
        expect(res.body.details).toEqual({ currentStatus: 'PENDING' });
      }
      expect(await rowOf(a.id)).toEqual(before);
      const block = {
        kind: 'PERIOD',
        startAt: iso('2026-11-10 13:30'),
        endAt: iso('2026-11-10 16:30'),
      };
      const preview = await post('/blocks/preview', block);
      expect(preview.status).toBe(200);
      expect(preview.body.affected).toEqual([]);
      expect((await post('/blocks', block)).status).toBe(201);
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });
  });
});
