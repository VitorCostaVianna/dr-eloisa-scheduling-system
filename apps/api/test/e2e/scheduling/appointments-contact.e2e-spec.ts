import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { createTestApp, loginAsDentist, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makePatient,
  seedProfessional,
} from '../../support/factories';

// Editar contato e observação pela API (PATCH /appointments/:id/contact); "agora" = segunda
// 09/11 08:00.
describe('Editar contato e observação (e2e)', () => {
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
    await ctx.prisma.notification.deleteMany();
    await ctx.prisma.appointmentEvent.deleteMany();
    await ctx.prisma.appointment.deleteMany();
    await ctx.prisma.patient.deleteMany();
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
  const editContact = (id: string, body: object) =>
    http()
      .patch(`/appointments/${id}/contact`)
      .set('Cookie', cookie)
      .send(body);
  const rowOf = (id: string) =>
    ctx.prisma.appointment.findUniqueOrThrow({ where: { id } });
  /** CONFIRMED de "Maria" terça 10/11 10:00–10:30; `extra` sobrescreve. */
  const futureConfirmed = (
    extra: Partial<Parameters<typeof makeAppointment>[1]> = {},
  ) =>
    makeAppointment(ctx.prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-10 10:00'),
      status: 'CONFIRMED',
      contactName: 'Maria',
      ...extra,
    });

  describe('[RN-38] editar contato e observação', () => {
    // CA-2.18: Dado um CONFIRMED futuro, quando ela corrige contactName e notes, então os
    // valores mudam, o Patient não muda, existe um AppointmentEvent contact_updated (sem os
    // valores) e nenhum e-mail é gerado.
    it('[CA-2.18] PATCH contactName "Maria Souza" e notes "Trazer exame" → 200 com AppointmentDto, Patient intocado, um CONTACT_UPDATED, nenhuma Notification', async () => {
      // Dado
      const patient = await makePatient(ctx.prisma, {
        phone: '+5511988887777',
        name: 'Maria',
      });
      const a = await futureConfirmed({ patientId: patient.id });
      const before = await rowOf(a.id);
      const patientBefore = await ctx.prisma.patient.findUniqueOrThrow({
        where: { id: patient.id },
      });
      const events = capture();
      // Quando
      const res = await editContact(a.id, {
        contactName: 'Maria Souza',
        notes: 'Trazer exame',
      });
      // Então
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: a.id,
        status: 'CONFIRMED',
        source: 'DENTIST',
        startAt: iso('2026-11-10 10:00'),
        endAt: iso('2026-11-10 10:30'),
        serviceId: null,
        procedureName: null,
        contactName: 'Maria Souza',
        contactEmail: null,
        notes: 'Trazer exame',
        patient: {
          id: patient.id,
          name: 'Maria',
          phone: '+5511988887777',
          email: null,
        },
        patientDiffers: { name: true, email: false },
        confirmedAt: before.confirmedAt?.toISOString() ?? null,
        cancelledBy: null,
        cancelReason: null,
        closedAt: null,
        allowedActions: ['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT'],
      });
      expect(
        await ctx.prisma.patient.findUniqueOrThrow({
          where: { id: patient.id },
        }),
      ).toEqual(patientBefore);
      const audit = await ctx.prisma.appointmentEvent.findMany();
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        appointmentId: a.id,
        type: 'CONTACT_UPDATED',
        actor: 'DENTIST',
        fromStatus: 'CONFIRMED',
        toStatus: 'CONFIRMED',
        fromStartAt: null,
        fromEndAt: null,
        toStartAt: null,
        toEndAt: null,
      });
      const emitted = events
        .list()
        .filter((e) => e.name === AppointmentEvents.ContactUpdated);
      expect(emitted).toHaveLength(1);
      expect(JSON.stringify(emitted)).not.toContain('Maria Souza');
      expect(JSON.stringify(emitted)).not.toContain('Trazer exame');
      expect(await ctx.prisma.notification.count()).toBe(0);
    });

    // Decisão 1: nada mudou → 200 com o agendamento como está, sem evento.
    it('mesmos valores → 200 inalterado, sem AppointmentEvent e sem evento', async () => {
      // Dado
      const a = await futureConfirmed({ notes: 'Trazer exame' });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const res = await editContact(a.id, {
        contactName: 'Maria',
        notes: 'Trazer exame',
      });
      // Então
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: a.id,
        contactName: 'Maria',
        notes: 'Trazer exame',
      });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    it('id inexistente → 404 NOT_FOUND', async () => {
      const res = await editContact(randomUUID(), { contactName: 'Maria' });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    });

    it('id malformado → 400 (ParseUUIDPipe), nunca 500', async () => {
      const res = await editContact('nao-e-um-uuid', { contactName: 'Maria' });
      expect(res.status).toBe(400);
    });
  });

  describe('[RN-38] e-mail e cancellationToken', () => {
    // CA-2.19: Dado um CONFIRMED futuro sem e-mail, quando ela inclui maria@x.com, então
    // cancellationToken passa a existir e nenhum e-mail é enviado nesse momento.
    it('[CA-2.19] incluir maria@x.com → 200, token gerado e fora da resposta, nenhuma Notification', async () => {
      // Dado
      const a = await futureConfirmed();
      // Quando
      const res = await editContact(a.id, { contactEmail: 'maria@x.com' });
      // Então
      expect(res.status).toBe(200);
      expect(res.body.contactEmail).toBe('maria@x.com');
      const row = await rowOf(a.id);
      expect(row.cancellationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(res.body).not.toHaveProperty('cancellationToken');
      expect(JSON.stringify(res.body)).not.toContain(row.cancellationToken);
      expect(await ctx.prisma.notification.count()).toBe(0);
    });

    // CA-2.20: Dado um CONFIRMED com e-mail e token T1, quando ela troca o e-mail, então o
    // token vira T2 ≠ T1, e o link com T1 passa a dar "link inválido". Quando ela remove o
    // e-mail, o token vira nulo.
    it.each([
      ['null', null],
      ["''", ''],
    ])(
      '[CA-2.20] trocar e-mail → T2 ≠ T1; contactEmail %s → e-mail e token nulos',
      async (_label, removal) => {
        // Dado
        const t1 = 'T1'.padEnd(43, 'e');
        const a = await futureConfirmed({
          contactEmail: 'maria@x.com',
          cancellationToken: t1,
        });
        // Quando: troca
        const changed = await editContact(a.id, {
          contactEmail: 'outra@x.com',
        });
        // Então
        expect(changed.status).toBe(200);
        expect(changed.body.contactEmail).toBe('outra@x.com');
        const rotated = await rowOf(a.id);
        expect(rotated.cancellationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(rotated.cancellationToken).not.toBe(t1);
        expect(
          await ctx.prisma.appointment.findUnique({
            where: { cancellationToken: t1 },
          }),
        ).toBeNull();
        // Quando: remove
        const removed = await editContact(a.id, { contactEmail: removal });
        // Então
        expect(removed.status).toBe(200);
        expect(removed.body.contactEmail).toBeNull();
        const cleared = await rowOf(a.id);
        expect(cleared.contactEmail).toBeNull();
        expect(cleared.cancellationToken).toBeNull();
        expect(await ctx.prisma.notification.count()).toBe(0);
      },
    );

    it('contactEmail "invalido" → 400 VALIDATION_FAILED com contactEmail, inalterado', async () => {
      // Dado
      const a = await futureConfirmed();
      const before = await rowOf(a.id);
      // Quando
      const res = await editContact(a.id, { contactEmail: 'invalido' });
      // Então
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toEqual(['contactEmail']);
      expect(await rowOf(a.id)).toEqual(before);
    });
  });

  describe('[RN-11] validação na borda', () => {
    // CA-2.21 (2ª parte): Dado o corpo da edição com campo phone, então 400
    // (forbidNonWhitelisted).
    it('[CA-2.21] corpo { phone } → 400 VALIDATION_FAILED com phone em fields, inalterado', async () => {
      // Dado
      const a = await futureConfirmed();
      const before = await rowOf(a.id);
      // Quando
      const res = await editContact(a.id, { phone: '+5511999990000' });
      // Então
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toContain('phone');
      expect(JSON.stringify(res.body)).not.toContain('5511999990000');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    it('corpo {} → 400 VALIDATION_FAILED com os três campos, inalterado', async () => {
      // Dado
      const a = await futureConfirmed();
      const before = await rowOf(a.id);
      // Quando
      const res = await editContact(a.id, {});
      // Então
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toEqual([
        'contactName',
        'contactEmail',
        'notes',
      ]);
      expect(await rowOf(a.id)).toEqual(before);
    });

    // contactName é obrigatório no agendamento: null não "apaga" o nome, é 400 (nunca 500).
    it('contactName null → 400 VALIDATION_FAILED com contactName, inalterado e sem evento', async () => {
      // Dado
      const a = await futureConfirmed();
      const before = await rowOf(a.id);
      // Quando
      const res = await editContact(a.id, { contactName: null });
      // Então
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toContain('contactName');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    // Foco da revisão, item 3: caractere de controle → 400, só o nome do campo em details.
    it.each([
      ['contactName', { contactName: 'Ma\u0007ria' }],
      ['contactName', { contactName: 'Maria\r\nSouza' }],
      ['notes', { notes: 'obs\u0000secreta' }],
      ['contactEmail', { contactEmail: 'maria@x.com\r\n' }],
    ])(
      'controle em %s → 400 VALIDATION_FAILED, inalterado',
      async (field, body) => {
        // Dado
        const a = await futureConfirmed();
        const before = await rowOf(a.id);
        // Quando
        const res = await editContact(a.id, body);
        // Então
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details.fields).toEqual([field]);
        expect(JSON.stringify(res.body)).not.toContain('secreta');
        expect(await rowOf(a.id)).toEqual(before);
        expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
      },
    );

    it('notes com 500 caracteres → 200, gravado inteiro', async () => {
      // Dado
      const a = await futureConfirmed();
      const notes = 'a'.repeat(500);
      // Quando
      const res = await editContact(a.id, { notes });
      // Então
      expect(res.status).toBe(200);
      expect(res.body.notes).toBe(notes);
      expect((await rowOf(a.id)).notes).toBe(notes);
    });

    it('notes com 501 caracteres → 400 VALIDATION_FAILED fields [notes], inalterado e sem evento', async () => {
      // Dado
      const a = await futureConfirmed();
      const before = await rowOf(a.id);
      const eventsBefore = await ctx.prisma.appointmentEvent.count();
      // Quando
      const res = await editContact(a.id, { notes: 'a'.repeat(501) });
      // Então
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toEqual(['notes']);
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(eventsBefore);
    });

    // professionalId nunca vem do cliente (forbidNonWhitelisted).
    it('corpo com professionalId → 400 VALIDATION_FAILED só com esse campo, inalterado e sem evento', async () => {
      // Dado
      const a = await futureConfirmed();
      const before = await rowOf(a.id);
      const eventsBefore = await ctx.prisma.appointmentEvent.count();
      // Quando
      const res = await editContact(a.id, {
        contactName: 'Maria Souza',
        professionalId: randomUUID(),
      });
      // Então
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toEqual(['professionalId']);
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(eventsBefore);
    });

    // Decisão 3: a observação aceita quebra de linha (CRLF normalizado para LF).
    it('notes com quebra de linha → 200, CRLF gravado como LF', async () => {
      // Dado
      const a = await futureConfirmed();
      // Quando
      const res = await editContact(a.id, {
        notes: 'linha 1\r\nlinha 2\nlinha 3',
      });
      // Então
      expect(res.status).toBe(200);
      expect(res.body.notes).toBe('linha 1\nlinha 2\nlinha 3');
      expect((await rowOf(a.id)).notes).toBe('linha 1\nlinha 2\nlinha 3');
    });
  });

  // Nesta fatia só CONFIRMED futuro é editável; PENDING chega na fatia 3 (RN-26).
  describe('[RN-38] só CONFIRMED futuro (PENDING na fatia 3)', () => {
    // CA-2.21: Dado um agendamento já iniciado ou encerrado, quando ela tenta editar contato
    // ou observação, então 422 ALREADY_STARTED (já iniciado) ou 409 INVALID_STATE
    // (encerrado) (decisão de design).
    it('[CA-2.21] agora 10:00; CONFIRMED que começou às 09:30 → 422 ALREADY_STARTED, inalterado', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 10:00');
      const a = await futureConfirmed({
        startAt: clinicInstant('2026-11-09 09:30'),
      });
      const before = await rowOf(a.id);
      // Quando
      const res = await editContact(a.id, { contactName: 'Maria Souza' });
      // Então
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('ALREADY_STARTED');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    it('[CA-2.21] COMPLETED → 409 INVALID_STATE com details.currentStatus, inalterado', async () => {
      // Dado
      const a = await futureConfirmed({
        startAt: clinicInstant('2026-11-06 10:00'),
        status: 'COMPLETED',
        closedAt: clinicInstant('2026-11-06 11:00'),
      });
      const before = await rowOf(a.id);
      // Quando
      const res = await editContact(a.id, { notes: 'Trazer exame' });
      // Então
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE');
      expect(res.body.details).toEqual({ currentStatus: 'COMPLETED' });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    it('[CA-2.21] CANCELLED futuro → 409 INVALID_STATE com details.currentStatus, inalterado', async () => {
      // Dado
      const a = await futureConfirmed({
        status: 'CANCELLED',
        closedAt: clinicInstant('2026-11-08 11:00'),
      });
      const before = await rowOf(a.id);
      // Quando
      const res = await editContact(a.id, { contactName: 'Maria Souza' });
      // Então
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE');
      expect(res.body.details).toEqual({ currentStatus: 'CANCELLED' });
      expect(await rowOf(a.id)).toEqual(before);
    });
  });
});
