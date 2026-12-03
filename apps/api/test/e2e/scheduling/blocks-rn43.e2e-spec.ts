import { randomUUID } from 'node:crypto';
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

// RN-43/RN-44 pela API; "agora" = segunda 09/11 08:00, salvo onde o teste diz outra coisa.
// Cenário da spec: A 13:30, B 14:30, C 15:30 na terça 10/11 (30 min), bloqueio 13:30–16:30.
describe('Bloqueio sobre agendamentos (e2e)', () => {
  let ctx: TestApp;
  let professionalId: string;
  let cookie: string[];

  const now = clinicInstant('2026-11-09 08:00');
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
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  const http = () => request(ctx.app.getHttpServer());
  const preview = (body: object) =>
    http().post('/blocks/preview').set('Cookie', cookie).send(body);
  const confirm = (body: object) =>
    http().post('/blocks').set('Cookie', cookie).send(body);
  const rowOf = (id: string) =>
    ctx.prisma.appointment.findUniqueOrThrow({ where: { id } });

  const TUESDAY_BLOCK = {
    kind: 'PERIOD',
    startAt: iso('2026-11-10 13:30'),
    endAt: iso('2026-11-10 16:30'),
  };

  /** Ter 10/11 a sáb 14/11 inteiros: cabem 240 agendamentos de 30 min. */
  const WEEK_BLOCK = {
    kind: 'FULL_DAYS',
    fromDate: '2026-11-10',
    toDate: '2026-11-14',
  };

  /** n CONFIRMED de 30 min em sequência a partir de ter 10/11 00:00, um paciente só. */
  const makeRun = async (n: number): Promise<string[]> => {
    const patient = await makePatient(ctx.prisma);
    const first = clinicInstant('2026-11-10 00:00');
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const { id } = await makeAppointment(ctx.prisma, {
        professionalId,
        patientId: patient.id,
        startAt: new Date(first.getTime() + i * 30 * 60_000),
        status: 'CONFIRMED',
      });
      ids.push(id);
    }
    return ids;
  };

  const makeABC = async (serviceId: string | null = null) => {
    const a = await makeAppointment(ctx.prisma, {
      professionalId,
      serviceId,
      startAt: clinicInstant('2026-11-10 13:30'),
      status: 'CONFIRMED',
      contactName: 'Ana',
      contactEmail: 'ana@x.com',
      notes: 'OBS-SECRETA',
    });
    const b = await makeAppointment(ctx.prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-10 14:30'),
      status: 'CONFIRMED',
      contactName: 'Bia',
    });
    const c = await makeAppointment(ctx.prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-10 15:30'),
      status: 'CONFIRMED',
      contactName: 'Cida',
    });
    return { a, b, c };
  };

  describe('[RN-43] bloqueio sobre agendamentos', () => {
    // professionalId nunca vem do cliente (forbidNonWhitelisted).
    it('POST /blocks/preview com professionalId → 400 VALIDATION_FAILED só com esse campo, nada gravado', async () => {
      // Dado
      const blocksBefore = await ctx.prisma.scheduleBlock.count();
      // Quando
      const res = await preview({
        ...TUESDAY_BLOCK,
        professionalId: randomUUID(),
      });
      // Então
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toEqual(['professionalId']);
      expect(await ctx.prisma.scheduleBlock.count()).toBe(blocksBefore);
    });

    // CA-2.11: Dado três CONFIRMED futuros na terça 10/11 à tarde (A, B, C), quando ela cria
    // um bloqueio 13:30–16:30 na terça, então a prévia lista A, B e C com todos marcados para
    // cancelar. Ao confirmar sem mudar nada, os três ficam CANCELLED, cancelReason = BLOCK, e
    // o bloqueio existe. [...] Se ela fechar a prévia sem confirmar, nada muda.
    it('[CA-2.11] POST /blocks/preview → 200 com A, B, C (patientName, hasEmail), nada gravado; POST /blocks com affectedIds → 201 e os três CANCELLED por BLOCK', async () => {
      // Dado
      const serviceName = `Limpeza ${randomUUID().slice(0, 8)}`;
      const service = await makeService(ctx.prisma, {
        professionalId,
        name: serviceName,
        durationMinutes: 30,
      });
      const { a, b, c } = await makeABC(service.id);
      // Quando: prévia
      const prev = await preview(TUESDAY_BLOCK);
      // Então
      expect(prev.status).toBe(200);
      expect(prev.body).toEqual({
        startAt: iso('2026-11-10 13:30'),
        endAt: iso('2026-11-10 16:30'),
        affected: [
          {
            id: a.id,
            startAt: iso('2026-11-10 13:30'),
            endAt: iso('2026-11-10 14:00'),
            patientName: 'Ana',
            procedureName: serviceName,
            status: 'CONFIRMED',
            hasEmail: true,
          },
          {
            id: b.id,
            startAt: iso('2026-11-10 14:30'),
            endAt: iso('2026-11-10 15:00'),
            patientName: 'Bia',
            procedureName: null,
            status: 'CONFIRMED',
            hasEmail: false,
          },
          {
            id: c.id,
            startAt: iso('2026-11-10 15:30'),
            endAt: iso('2026-11-10 16:00'),
            patientName: 'Cida',
            procedureName: null,
            status: 'CONFIRMED',
            hasEmail: false,
          },
        ],
      });
      // Só nome e horário: nunca e-mail ou observação (CLAUDE.md §4.1).
      expect(JSON.stringify(prev.body)).not.toContain('ana@x.com');
      expect(JSON.stringify(prev.body)).not.toContain('OBS-SECRETA');
      // Fechar a prévia sem confirmar → nada muda.
      expect(await ctx.prisma.scheduleBlock.count()).toBe(0);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
      for (const x of [a, b, c]) {
        expect((await rowOf(x.id)).status).toBe('CONFIRMED');
      }
      // Quando: confirma sem mudar nada
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: [a.id, b.id, c.id],
        keepIds: [],
      });
      // Então
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        startAt: iso('2026-11-10 13:30'),
        endAt: iso('2026-11-10 16:30'),
        reason: null,
        createdAt: expect.any(String),
      });
      expect(await ctx.prisma.scheduleBlock.count()).toBe(1);
      for (const x of [a, b, c]) {
        const row = await rowOf(x.id);
        expect(row.status).toBe('CANCELLED');
        expect(row.cancelledBy).toBe('DENTIST');
        expect(row.cancelReason).toBe('BLOCK');
        expect(row.closedAt).toEqual(now);
      }
      expect(await ctx.prisma.appointmentEvent.count()).toBe(3);
    });

    // CA-2.11 (2ª parte): marcando B para manter, A e C são cancelados, B continua
    // CONFIRMED dentro do bloqueio, e a disponibilidade pública da tarde continua vazia.
    it('[CA-2.11] POST /blocks com keepIds [B] → 201; A e C CANCELLED, B CONFIRMED; GET /public/availability de ter 10/11 só com a manhã', async () => {
      // Dado
      const service = await makeService(ctx.prisma, {
        professionalId,
        durationMinutes: 30,
      });
      const { a, b, c } = await makeABC();
      const bBefore = await rowOf(b.id);
      // Quando
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: [a.id, b.id, c.id],
        keepIds: [b.id],
      });
      // Então
      expect(res.status).toBe(201);
      expect((await rowOf(a.id)).status).toBe('CANCELLED');
      expect(await rowOf(b.id)).toEqual(bBefore);
      expect((await rowOf(c.id)).status).toBe('CANCELLED');
      const avail = await http().get(
        `/public/availability?from=2026-11-10&to=2026-11-10&serviceId=${service.id}`,
      );
      expect(avail.status).toBe(200);
      expect(avail.body.days[0].starts).toEqual(
        ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30'].map((t) =>
          iso(`2026-11-10 ${t}`),
        ),
      );
    });

    // CA-2.12: Dado a prévia de um bloqueio com A e B, quando um terceiro agendamento entra
    // no período (ou A é cancelado) antes da confirmação, então a confirmação enviando
    // affectedIds = [A, B] responde 409 com a lista atualizada, e nada é criado nem
    // cancelado. keepIds com id fora de affectedIds → 422.
    it('[CA-2.12] prévia com A e B; C entra; POST /blocks com affectedIds [A,B] → 409 BLOCK_AFFECTED_CHANGED com details.affected [A,B,C], nada criado nem cancelado', async () => {
      // Dado
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 13:30'),
        status: 'CONFIRMED',
        contactName: 'Ana',
        contactEmail: 'ana@x.com',
      });
      const b = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 14:30'),
        status: 'CONFIRMED',
        contactName: 'Bia',
      });
      const prev = await preview(TUESDAY_BLOCK);
      expect(prev.status).toBe(200);
      expect(prev.body.affected.map((x: { id: string }) => x.id)).toEqual([
        a.id,
        b.id,
      ]);
      const c = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 15:30'),
        status: 'CONFIRMED',
        contactName: 'Cida',
      });
      const blocksBefore = await ctx.prisma.scheduleBlock.count();
      const auditBefore = await ctx.prisma.appointmentEvent.count();
      // Quando
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: [a.id, b.id],
        keepIds: [],
      });
      // Então
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('BLOCK_AFFECTED_CHANGED');
      expect(res.body.details.affected).toEqual([
        {
          id: a.id,
          startAt: iso('2026-11-10 13:30'),
          endAt: iso('2026-11-10 14:00'),
          patientName: 'Ana',
          procedureName: null,
          status: 'CONFIRMED',
          hasEmail: true,
        },
        {
          id: b.id,
          startAt: iso('2026-11-10 14:30'),
          endAt: iso('2026-11-10 15:00'),
          patientName: 'Bia',
          procedureName: null,
          status: 'CONFIRMED',
          hasEmail: false,
        },
        {
          id: c.id,
          startAt: iso('2026-11-10 15:30'),
          endAt: iso('2026-11-10 16:00'),
          patientName: 'Cida',
          procedureName: null,
          status: 'CONFIRMED',
          hasEmail: false,
        },
      ]);
      expect(JSON.stringify(res.body)).not.toContain('ana@x.com');
      expect(blocksBefore).toBe(0);
      expect(await ctx.prisma.scheduleBlock.count()).toBe(blocksBefore);
      expect(auditBefore).toBe(0);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(auditBefore);
      for (const x of [a, b, c]) {
        expect((await rowOf(x.id)).status).toBe('CONFIRMED');
      }
    });

    it('[CA-2.12] prévia com A e B; A é cancelado antes; POST /blocks com affectedIds [A,B] → 409 BLOCK_AFFECTED_CHANGED com details.affected [B], nada criado nem cancelado', async () => {
      // Dado
      const a = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 13:30'),
        status: 'CONFIRMED',
        contactName: 'Ana',
      });
      const b = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 14:30'),
        status: 'CONFIRMED',
        contactName: 'Bia',
      });
      const prev = await preview(TUESDAY_BLOCK);
      expect(prev.status).toBe(200);
      expect(prev.body.affected.map((x: { id: string }) => x.id)).toEqual([
        a.id,
        b.id,
      ]);
      // A é cancelado antes da confirmação (outra aba).
      const cancel = await http()
        .post(`/appointments/${a.id}/cancel`)
        .set('Cookie', cookie)
        .send({ notifyPatient: false });
      expect(cancel.status).toBe(200);
      const rowsBefore = await Promise.all([a, b].map((x) => rowOf(x.id)));
      expect(rowsBefore[0].status).toBe('CANCELLED');
      const blocksBefore = await ctx.prisma.scheduleBlock.count();
      const auditBefore = await ctx.prisma.appointmentEvent.count();
      // Quando
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: [a.id, b.id],
        keepIds: [],
      });
      // Então
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('BLOCK_AFFECTED_CHANGED');
      expect(res.body.details.affected).toEqual([
        {
          id: b.id,
          startAt: iso('2026-11-10 14:30'),
          endAt: iso('2026-11-10 15:00'),
          patientName: 'Bia',
          procedureName: null,
          status: 'CONFIRMED',
          hasEmail: false,
        },
      ]);
      expect(blocksBefore).toBe(0);
      expect(await ctx.prisma.scheduleBlock.count()).toBe(blocksBefore);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(await Promise.all([a, b].map((x) => rowOf(x.id)))).toEqual(
        rowsBefore,
      );
    });

    it('[CA-2.12] keepIds [X] fora de affectedIds → 422 INVALID_KEEP_IDS, nada criado nem cancelado', async () => {
      // Dado
      const { a, b, c } = await makeABC();
      const blocksBefore = await ctx.prisma.scheduleBlock.count();
      // Quando
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: [a.id, b.id, c.id],
        keepIds: [randomUUID()],
      });
      // Então
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('INVALID_KEEP_IDS');
      expect(blocksBefore).toBe(0);
      expect(await ctx.prisma.scheduleBlock.count()).toBe(blocksBefore);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
      for (const x of [a, b, c]) {
        expect((await rowOf(x.id)).status).toBe('CONFIRMED');
      }
    });

    // CA-2.17: Dado "agora" = terça 10/11 14:10 e um CONFIRMED 14:00–15:00 (em andamento) e
    // outro 15:00–15:30, quando ela cria um bloqueio 13:30–16:30 na terça, então a prévia
    // lista só o de 15:00; o de 14:00 não aparece e continua CONFIRMED depois da confirmação.
    it('[CA-2.17] agora ter 14:10; prévia 200 só com o de 15:00; POST /blocks 201; o de 14:00 continua CONFIRMED', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-10 14:10');
      const running = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 14:00'),
        durationMinutes: 60,
        status: 'CONFIRMED',
        contactName: 'Em Andamento',
      });
      const next = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 15:00'),
        durationMinutes: 30,
        status: 'CONFIRMED',
        contactName: 'Depois',
      });
      const auditBefore = await ctx.prisma.appointmentEvent.count();
      // Quando: prévia
      const prev = await preview(TUESDAY_BLOCK);
      // Então
      expect(prev.status).toBe(200);
      expect(prev.body.affected).toEqual([
        {
          id: next.id,
          startAt: iso('2026-11-10 15:00'),
          endAt: iso('2026-11-10 15:30'),
          patientName: 'Depois',
          procedureName: null,
          status: 'CONFIRMED',
          hasEmail: false,
        },
      ]);
      // Quando: confirma
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: [next.id],
        keepIds: [],
      });
      // Então
      expect(res.status).toBe(201);
      expect((await rowOf(running.id)).status).toBe('CONFIRMED');
      expect((await rowOf(next.id)).status).toBe('CANCELLED');
      expect((await rowOf(next.id)).cancelReason).toBe('BLOCK');
      // Um AppointmentEvent só, o do cancelado; nenhum para o em andamento.
      expect(auditBefore).toBe(0);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(auditBefore + 1);
      expect(
        (await ctx.prisma.appointmentEvent.findMany()).map(
          (e) => e.appointmentId,
        ),
      ).toEqual([next.id]);
    });

    // Foco item 7: a comparação é de conjunto (ordem e repetição não importam).
    it('affectedIds em outra ordem e keepIds com duplicata → 201; só o mantido fica CONFIRMED', async () => {
      // Dado
      const { a, b, c } = await makeABC();
      // Quando
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: [c.id, a.id, b.id, a.id],
        keepIds: [b.id, b.id],
      });
      // Então
      expect(res.status).toBe(201);
      expect((await rowOf(a.id)).status).toBe('CANCELLED');
      expect((await rowOf(b.id)).status).toBe('CONFIRMED');
      expect((await rowOf(c.id)).status).toBe('CANCELLED');
      expect(await ctx.prisma.appointmentEvent.count()).toBe(2);
    });

    // Foco item 7: prévia vazia → cria direto com affectedIds = [].
    it('período sem agendamentos: prévia 200 com affected [] e POST /blocks com affectedIds [] → 201', async () => {
      // Dado: um agendamento fora do período não conta
      await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 16:30'),
        status: 'CONFIRMED',
      });
      // Quando
      const prev = await preview(TUESDAY_BLOCK);
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: [],
        keepIds: [],
      });
      // Então
      expect(prev.status).toBe(200);
      expect(prev.body).toEqual({
        startAt: iso('2026-11-10 13:30'),
        endAt: iso('2026-11-10 16:30'),
        affected: [],
      });
      expect(res.status).toBe(201);
      expect(await ctx.prisma.scheduleBlock.count()).toBe(1);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    it('POST /blocks com affectedIds que não são UUID → 400 VALIDATION_FAILED, nada gravado', async () => {
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: ['nao-e-uuid'],
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(await ctx.prisma.scheduleBlock.count()).toBe(0);
    });

    // CA-2.22 (limite): Dado um bloqueio que intersecta 201 agendamentos CONFIRMED futuros,
    // quando ela pede a prévia ou confirma, então a resposta é 422 BLOCK_TOO_MANY_AFFECTED,
    // nenhum bloqueio é criado e nenhum agendamento muda; com exatamente 200, a prévia lista
    // os 200. RN-43: affectedIds/keepIds aceitam até 200 ids.
    it('[CA-2.22] 201 CONFIRMED futuros → POST /blocks/preview 422 e POST /blocks 422 BLOCK_TOO_MANY_AFFECTED; nenhum bloqueio, nenhum agendamento alterado', async () => {
      // Dado
      await makeRun(201);
      const rowsBefore = await ctx.prisma.appointment.findMany({
        orderBy: { startAt: 'asc' },
      });
      expect(rowsBefore).toHaveLength(201);
      const blocksBefore = await ctx.prisma.scheduleBlock.count();
      const auditBefore = await ctx.prisma.appointmentEvent.count();
      // Quando: prévia
      const prev = await preview(WEEK_BLOCK);
      // Então
      expect(prev.status).toBe(422);
      expect(prev.body.code).toBe('BLOCK_TOO_MANY_AFFECTED');
      // Quando: confirma (a prévia não deu lista; affectedIds ausente)
      const res = await confirm(WEEK_BLOCK);
      // Então
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('BLOCK_TOO_MANY_AFFECTED');
      expect(blocksBefore).toBe(0);
      expect(await ctx.prisma.scheduleBlock.count()).toBe(blocksBefore);
      expect(auditBefore).toBe(0);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(
        await ctx.prisma.appointment.findMany({ orderBy: { startAt: 'asc' } }),
      ).toEqual(rowsBefore);
    });

    it('[CA-2.22] exatamente 200 CONFIRMED futuros → POST /blocks/preview 200 com os 200, por horário', async () => {
      // Dado
      const ids = await makeRun(200);
      // Quando
      const prev = await preview(WEEK_BLOCK);
      // Então
      expect(prev.status).toBe(200);
      expect(prev.body.startAt).toBe(iso('2026-11-10 00:00'));
      expect(prev.body.endAt).toBe(iso('2026-11-15 00:00'));
      expect(prev.body.affected.map((x: { id: string }) => x.id)).toEqual(ids);
    });

    it('[CA-2.22] affectedIds com 201 ids → 400 VALIDATION_FAILED, nada gravado', async () => {
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: Array.from({ length: 201 }, () => randomUUID()),
        keepIds: [],
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(await ctx.prisma.scheduleBlock.count()).toBe(0);
    });

    it('[CA-2.22] keepIds com 201 ids → 400 VALIDATION_FAILED, nada gravado', async () => {
      const ids = Array.from({ length: 201 }, () => randomUUID());
      const res = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: ids.slice(0, 200),
        keepIds: ids,
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(await ctx.prisma.scheduleBlock.count()).toBe(0);
    });
  });

  describe('[RN-44] apagar bloqueio não ressuscita nada', () => {
    // CA-2.13: Dado um bloqueio que cancelou agendamentos, quando ela apaga o bloqueio, então
    // os agendamentos continuam CANCELLED (RN-44).
    it('[CA-2.13] DELETE /blocks/:id → 204 e GET /appointments/:id de A continua CANCELLED', async () => {
      // Dado
      const { a, b, c } = await makeABC();
      const created = await confirm({
        ...TUESDAY_BLOCK,
        affectedIds: [a.id, b.id, c.id],
        keepIds: [],
      });
      expect(created.status).toBe(201);
      expect((await rowOf(a.id)).status).toBe('CANCELLED');
      const auditBefore = await ctx.prisma.appointmentEvent.count();
      // Quando
      const del = await http()
        .delete(`/blocks/${created.body.id}`)
        .set('Cookie', cookie);
      // Então
      expect(del.status).toBe(204);
      const detail = await http()
        .get(`/appointments/${a.id}`)
        .set('Cookie', cookie);
      expect(detail.status).toBe(200);
      expect(detail.body).toMatchObject({
        id: a.id,
        status: 'CANCELLED',
        cancelledBy: 'DENTIST',
        cancelReason: 'BLOCK',
      });
      for (const x of [b, c]) {
        expect((await rowOf(x.id)).status).toBe('CANCELLED');
      }
      expect(await ctx.prisma.appointmentEvent.count()).toBe(auditBefore);
    });
  });
});
