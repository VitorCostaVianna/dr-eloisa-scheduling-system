import { randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import { NotificationDispatcherService } from '../../../src/notifications/application/notification-dispatcher.service';
import { NotificationRepository } from '../../../src/notifications/infra/notification.repository';
import { ApprovalDeadlineSweeper } from '../../../src/scheduling/application/approval-deadline.sweeper';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { createTestApp, loginAsDentist, type TestApp } from '../../support/app';
import { BASE_NOW, clinicInstant } from '../../support/clock';
import { truncateAll } from '../../support/db';
import {
  makeAppointment,
  makeAppointmentEvent,
  makeService,
  seedProfessional,
} from '../../support/factories';
import { captureLogs } from '../../support/logs';
import { makePublicBookingBody } from '../../support/public-booking';

// O limite das rotas públicas tem teste próprio.
const noThrottle: ThrottlerStorage = {
  increment: () =>
    Promise.resolve({
      totalHits: 1,
      timeToExpire: 0,
      isBlocked: false,
      timeToBlockExpire: 0,
    }),
};

const PATIENT = 'maria@example.com';
const DENTIST = 'dentista@example.com'; // DENTIST_NOTIFICATION_EMAIL do .env.test
const WEB = 'http://localhost:3000';

/** Assunto fixo por tipo (RN-64) e destinatário de cada um (RN-60, RN-61). */
const EMAILS = {
  request_received: [PATIENT, 'Recebemos seu pedido de consulta'],
  dentist_new_request: [DENTIST, 'Novo pedido de consulta'],
  confirmed: [PATIENT, 'Sua consulta foi confirmada'],
  direct_booking: [PATIENT, 'Sua consulta foi marcada'],
  rejected: [PATIENT, 'Sobre o seu pedido de consulta'],
  cancelled_timeout: [PATIENT, 'Seu pedido de consulta foi cancelado'],
  cancelled_block: [PATIENT, 'Sua consulta foi cancelada'],
  cancelled_dentist: [PATIENT, 'Sua consulta foi cancelada'],
  patient_cancelled_confirmation: [PATIENT, 'Cancelamento confirmado'],
  dentist_patient_cancelled: [DENTIST, 'Um paciente cancelou a consulta'],
  rescheduled: [PATIENT, 'Sua consulta foi remarcada'],
} as const;
type Kind = keyof typeof EMAILS;

// "Agora" = BASE_NOW (domingo 01/11 12:00), salvo onde o teste diz outra coisa.
// Agendamento de referência: segunda 09/11 10:00.
describe('E-mails por transição (e2e)', () => {
  let ctx: TestApp;
  let professionalId: string;
  let cookie: string[];

  const iso = (local: string) => clinicInstant(local).toISOString();
  const MONDAY_10 = '2026-11-09 10:00';
  const MONDAY_10_TEXT = 'segunda-feira, 9 de novembro, 10:00';

  beforeAll(async () => {
    ctx = await createTestApp({ throttlerStorage: noThrottle });
    await truncateAll(ctx.prisma);
    ({ professionalId } = await seedProfessional(ctx.prisma));
    // Um login só: POST /auth/login limita a 5 por minuto.
    cookie = await loginAsDentist(ctx.app);
  });

  beforeEach(async () => {
    ctx.clock.current = BASE_NOW;
    // Não usa truncateAll: apagaria o usuário do cookie.
    await ctx.prisma.notification.deleteMany();
    await ctx.prisma.appointmentEvent.deleteMany();
    await ctx.prisma.appointment.deleteMany();
    await ctx.prisma.patient.deleteMany();
    await ctx.prisma.service.deleteMany();
    await ctx.prisma.scheduleBlock.deleteMany();
    ctx.email.sent = [];
    ctx.email.failNext(0);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  const http = () => request(ctx.app.getHttpServer());
  const dentistPost = (url: string, body: object) =>
    http().post(url).set('Cookie', cookie).send(body);
  const dentistPatch = (url: string, body: object) =>
    http().patch(url).set('Cookie', cookie).send(body);
  const publicRequest = (extra: { serviceId?: string; notes?: string } = {}) =>
    http()
      .post('/public/appointments')
      .send(makePublicBookingBody({ startAt: iso(MONDAY_10), ...extra }));
  const linkConfirm = (token: string) =>
    http().post('/public/cancellation/confirm').send({ token });
  const sweep = () => ctx.app.get(ApprovalDeadlineSweeper).run(ctx.clock.now());
  const dispatch = () =>
    ctx.app.get(NotificationDispatcherService).run(ctx.clock.now());
  const statusOf = async (id: string) =>
    (await ctx.prisma.appointment.findUniqueOrThrow({ where: { id } })).status;

  const make = async (
    status: 'PENDING' | 'CONFIRMED',
    extra: Partial<Parameters<typeof makeAppointment>[1]> = {},
  ) => {
    const token = randomUUID().padEnd(43, 'k');
    const { id } = await makeAppointment(ctx.prisma, {
      professionalId,
      startAt: clinicInstant(MONDAY_10),
      createdAt: BASE_NOW,
      status,
      source: status === 'PENDING' ? 'PUBLIC' : 'DENTIST',
      contactName: 'Maria Silva',
      contactEmail: PATIENT,
      cancellationToken: token,
      ...extra,
    });
    return { id, token };
  };

  /**
   * A outbox tem exatamente estes tipos, ligados ao evento de auditoria da transição, e o
   * despacho manda exatamente um e-mail de cada, ao destinatário certo.
   */
  const expectEmails = async (appointmentId: string, kinds: Kind[]) => {
    const rows = await ctx.prisma.notification.findMany();
    expect(rows.map((r) => r.kind).sort()).toEqual([...kinds].sort());
    if (kinds.length > 0) {
      const audit = await ctx.prisma.appointmentEvent.findFirstOrThrow({
        where: { appointmentId },
        orderBy: { seq: 'desc' },
      });
      for (const row of rows) {
        expect(row).toMatchObject({
          appointmentId,
          dedupeKey: `${row.kind}:${audit.id}`,
          status: 'PENDING',
          attempts: 0,
          createdAt: ctx.clock.now(),
          nextAttemptAt: ctx.clock.now(),
        });
      }
    }

    expect(await dispatch()).toEqual({
      sent: kinds.length,
      failed: 0,
      skipped: 0,
    });
    expect(ctx.email.sent.map((m) => `${m.to} | ${m.subject}`).sort()).toEqual(
      kinds.map((k) => `${EMAILS[k][0]} | ${EMAILS[k][1]}`).sort(),
    );
    const after = await ctx.prisma.notification.findMany();
    expect(after.map((r) => r.status)).toEqual(kinds.map(() => 'SENT'));
  };

  const mailTo = (to: string) => {
    const found = ctx.email.sent.filter((m) => m.to === to);
    expect(found).toHaveLength(1);
    return found[0];
  };

  describe('[RN-61] e-mail da dentista', () => {
    // CA-4.1: Dado um pedido novo, então a dentista recebe um e-mail com nome do paciente,
    // data, hora, procedimento (ou "sem procedimento") e link para o pedido no painel.
    it('[CA-4.1] com procedimento: nome, data, hora, procedimento e link do painel', async () => {
      const service = await makeService(ctx.prisma, {
        professionalId,
        name: 'Limpeza',
      });
      const res = await publicRequest({
        serviceId: service.id,
        notes: 'observacao-marcador',
      }).expect(201);
      const { id, cancellationToken } = res.body as {
        id: string;
        cancellationToken: string;
      };

      await dispatch();

      const mail = mailTo(DENTIST);
      for (const body of [mail.text, mail.html]) {
        expect(body).toContain('Maria Silva');
        expect(body).toContain(MONDAY_10_TEXT);
        expect(body).toContain('Limpeza');
        expect(body).toContain(`${WEB}/dashboard/pedidos/${id}`);
        expect(body).not.toContain(cancellationToken);
        expect(body).not.toContain('observacao-marcador');
      }
      expect(mail.subject).toBe('Novo pedido de consulta');
      expect(mail.replyTo).toBe('contato@example.com');
    });

    it('[CA-4.1] sem procedimento: o e-mail diz "sem procedimento"', async () => {
      const res = await publicRequest().expect(201);
      const { id } = res.body as { id: string };

      await dispatch();

      const mail = mailTo(DENTIST);
      expect(mail.text).toContain('Maria Silva');
      expect(mail.text).toContain(MONDAY_10_TEXT);
      expect(mail.text).toContain('sem procedimento');
      expect(mail.text).toContain(`${WEB}/dashboard/pedidos/${id}`);
    });
  });

  describe('[RN-60] e-mail de pedido recebido', () => {
    // CA-4.2: Dado um pedido novo com e-mail, então o paciente recebe "pedido recebido" com
    // o link de cancelamento.
    it('[CA-4.2] paciente recebe "pedido recebido" com o link de cancelamento', async () => {
      const res = await publicRequest({ notes: 'observacao-marcador' }).expect(
        201,
      );
      const { cancellationToken } = res.body as { cancellationToken: string };

      await dispatch();

      const mail = mailTo(PATIENT);
      expect(mail.subject).toBe('Recebemos seu pedido de consulta');
      for (const body of [mail.text, mail.html]) {
        expect(body).toContain(`${WEB}/cancelar#${cancellationToken}`);
        expect(body).toContain(MONDAY_10_TEXT);
        expect(body).not.toContain('observacao-marcador');
      }
    });
  });

  // CA-4.3: Para cada transição da tabela da seção 5, então o e-mail da coluna "E-mail" é
  // enviado para contactEmail, e nenhum outro (inclusive: expiração e edição de contato não
  // enviam nada).
  describe('[RN-60] tabela de transições', () => {
    it('[CA-4.3] T1 pedido: paciente (recebido) e dentista (novo pedido)', async () => {
      const res = await publicRequest().expect(201);
      await expectEmails((res.body as { id: string }).id, [
        'request_received',
        'dentist_new_request',
      ]);
    });

    const direct = (notifyPatient: boolean, email: string | null) =>
      dentistPost('/appointments', {
        idempotencyKey: randomUUID(),
        startAt: iso(MONDAY_10),
        durationMinutes: 30,
        name: 'Maria Silva',
        phone: '(31) 98888-7777',
        email,
        notifyPatient,
      }).expect(201);

    it('[CA-4.3] T2 marcação direta com aviso: confirmação ao paciente', async () => {
      const res = await direct(true, PATIENT);
      const { id } = res.body as { id: string };
      await expectEmails(id, ['direct_booking']);
      const row = await ctx.prisma.appointment.findUniqueOrThrow({
        where: { id },
      });
      expect(mailTo(PATIENT).text).toContain(
        `${WEB}/cancelar#${row.cancellationToken}`,
      );
    });

    it('[CA-4.3] T2 marcação direta sem aviso: nada', async () => {
      const res = await direct(false, PATIENT);
      await expectEmails((res.body as { id: string }).id, []);
    });

    it('[CA-4.3] T3 aprovação: confirmação', async () => {
      const { id } = await make('PENDING');
      await dentistPost(`/appointments/${id}/approve`, {}).expect(200);
      await expectEmails(id, ['confirmed']);
    });

    it('[CA-4.3] T4 recusa: aviso com a justificativa e o horário sugerido', async () => {
      const { id } = await make('PENDING');
      await dentistPost(`/appointments/${id}/reject`, {
        rejectionMessage: 'Estarei em um curso.',
        suggestedStartAt: iso('2026-11-10 14:00'),
      }).expect(200);
      await expectEmails(id, ['rejected']);
      const { text } = mailTo(PATIENT);
      expect(text).toContain('Estarei em um curso.');
      expect(text).toContain('terça-feira, 10 de novembro, 14:00');
    });

    it('[CA-4.3] T5 paciente cancela o PENDING: confirmação ao paciente e aviso à dentista', async () => {
      const { id, token } = await make('PENDING');
      await linkConfirm(token).expect(200);
      await expectEmails(id, [
        'patient_cancelled_confirmation',
        'dentist_patient_cancelled',
      ]);
      const toDentist = mailTo(DENTIST);
      expect(toDentist.text).toContain(`${WEB}/dashboard/pedidos/${id}`);
      expect(toDentist.text).not.toContain(token);
    });

    // Review Focus 5 / RN-54: depois do prazo, o clique no link vira cancelamento por prazo.
    it('[CA-4.3] T5b link com o prazo vencido: só o aviso de prazo, nada para a dentista', async () => {
      const { id, token } = await make('PENDING');
      ctx.clock.current = clinicInstant('2026-11-08 11:00');
      const res = await linkConfirm(token).expect(200);
      expect(res.body).toMatchObject({ cancelReason: 'APPROVAL_TIMEOUT' });
      await expectEmails(id, ['cancelled_timeout']);
    });

    it('[CA-4.3] T6 cancelado pelo job do prazo: aviso ao paciente', async () => {
      const { id } = await make('PENDING');
      ctx.clock.current = clinicInstant('2026-11-08 11:00');
      await sweep();
      expect(await statusOf(id)).toBe('CANCELLED');
      await expectEmails(id, ['cancelled_timeout']);
    });

    const block = (id: string) =>
      dentistPost('/blocks', {
        kind: 'PERIOD',
        startAt: iso('2026-11-09 09:00'),
        endAt: iso('2026-11-09 11:00'),
        affectedIds: [id],
        keepIds: [],
      }).expect(201);

    it.each(['PENDING', 'CONFIRMED'] as const)(
      '[CA-4.3] T7 bloqueio sobre %s: aviso ao paciente',
      async (status) => {
        const { id } = await make(status);
        await block(id);
        expect(await statusOf(id)).toBe('CANCELLED');
        await expectEmails(id, ['cancelled_block']);
      },
    );

    it('[CA-4.3] T8 expiração: nada', async () => {
      // Pedido em cima da hora (menos de 24h antes).
      const { id } = await make('PENDING', {
        createdAt: clinicInstant('2026-11-09 00:00'),
      });
      ctx.clock.current = clinicInstant(MONDAY_10);
      await sweep();
      expect(await statusOf(id)).toBe('EXPIRED');
      await expectEmails(id, []);
    });

    const reschedule = (id: string, notifyPatient: boolean) =>
      dentistPatch(`/appointments/${id}/schedule`, {
        startAt: iso('2026-11-10 14:00'),
        durationMinutes: 30,
        notifyPatient,
      }).expect(200);

    it('[CA-4.3] T9 remarcação com aviso: novo horário e link', async () => {
      const { id, token } = await make('CONFIRMED');
      await reschedule(id, true);
      await expectEmails(id, ['rescheduled']);
      const { text } = mailTo(PATIENT);
      expect(text).toContain('terça-feira, 10 de novembro, 14:00');
      expect(text).toContain(`${WEB}/cancelar#${token}`);
    });

    it('[CA-4.3] T10 paciente cancela o CONFIRMED: confirmação ao paciente e aviso à dentista', async () => {
      const { id, token } = await make('CONFIRMED');
      await linkConfirm(token).expect(200);
      await expectEmails(id, [
        'patient_cancelled_confirmation',
        'dentist_patient_cancelled',
      ]);
    });

    const cancel = (id: string, notifyPatient: boolean) =>
      dentistPost(`/appointments/${id}/cancel`, { notifyPatient }).expect(200);

    it('[CA-4.3] T11 cancelamento pela dentista com aviso', async () => {
      const { id } = await make('CONFIRMED');
      await cancel(id, true);
      await expectEmails(id, ['cancelled_dentist']);
    });

    it.each(['complete', 'no-show'])(
      '[CA-4.3] T12 %s: nada',
      async (action) => {
        const { id } = await make('CONFIRMED');
        ctx.clock.current = clinicInstant('2026-11-09 11:00');
        await dentistPost(`/appointments/${id}/${action}`, {}).expect(200);
        await expectEmails(id, []);
      },
    );

    it('[CA-4.3] T13 edição de contato: nada, nem com e-mail novo', async () => {
      const { id } = await make('CONFIRMED');
      await dentistPatch(`/appointments/${id}/contact`, {
        contactEmail: 'outro@example.com',
      }).expect(200);
      await expectEmails(id, []);
    });

    // CA-4.5: Dado "avisar paciente" desmarcado numa remarcação ou cancelamento pela
    // dentista, então o paciente não recebe e-mail.
    it('[CA-4.5] remarcação sem aviso: nenhum e-mail', async () => {
      const { id } = await make('CONFIRMED');
      await reschedule(id, false);
      await expectEmails(id, []);
    });

    it('[CA-4.5] cancelamento pela dentista sem aviso: nenhum e-mail', async () => {
      const { id } = await make('CONFIRMED');
      await cancel(id, false);
      await expectEmails(id, []);
    });

    // CA-4.4: Dado um agendamento sem contactEmail, então nenhum e-mail de paciente é
    // gerado, em nenhuma transição.
    const noEmail = { contactEmail: null, cancellationToken: null };

    it('[CA-4.4] T1 sem e-mail: só o aviso à dentista', async () => {
      // A rota pública exige e-mail: o evento é emitido direto.
      const { id } = await make('PENDING', noEmail);
      const audit = await makeAppointmentEvent(ctx.prisma, {
        appointmentId: id,
      });
      await ctx.app.get(EventEmitter2).emitAsync(AppointmentEvents.Requested, {
        appointmentId: id,
        auditEventId: audit.id,
        occurredAt: ctx.clock.now().toISOString(),
        actor: 'PATIENT',
      });
      await expectEmails(id, ['dentist_new_request']);
    });

    it('[CA-4.4] T2 sem e-mail, mesmo com "avisar" marcado: nada', async () => {
      const res = await direct(true, null);
      await expectEmails((res.body as { id: string }).id, []);
    });

    it.each([
      ['T3', 'PENDING', 'approve', {}],
      ['T4', 'PENDING', 'reject', {}],
      ['T11', 'CONFIRMED', 'cancel', { notifyPatient: true }],
    ] as const)(
      '[CA-4.4] %s sem e-mail: nada',
      async (_t, status, action, body) => {
        const { id } = await make(status, noEmail);
        await dentistPost(`/appointments/${id}/${action}`, body).expect(200);
        await expectEmails(id, []);
      },
    );

    it('[CA-4.4] T6 sem e-mail: nada', async () => {
      const { id } = await make('PENDING', noEmail);
      ctx.clock.current = clinicInstant('2026-11-08 11:00');
      await sweep();
      expect(await statusOf(id)).toBe('CANCELLED');
      await expectEmails(id, []);
    });

    it('[CA-4.4] T7 sem e-mail: nada', async () => {
      const { id } = await make('CONFIRMED', noEmail);
      await block(id);
      await expectEmails(id, []);
    });

    it('[CA-4.4] T9 sem e-mail: nada', async () => {
      const { id } = await make('CONFIRMED', noEmail);
      await reschedule(id, true);
      await expectEmails(id, []);
    });
  });

  // CA-4.12: Dado o provedor de e-mail fora do ar, então a transição do agendamento
  // acontece normalmente (e-mail não bloqueia a agenda), a notificação fica PENDING com
  // retentativa.
  describe('[RN-60] e-mail não bloqueia a agenda', () => {
    it('[CA-4.12] provedor fora do ar: pedido e aprovação respondem sucesso, notificações ficam PENDING', async () => {
      ctx.email.failNext(100);

      const res = await publicRequest().expect(201);
      const { id } = res.body as { id: string };
      await dentistPost(`/appointments/${id}/approve`, {}).expect(200);
      expect(await statusOf(id)).toBe('CONFIRMED');

      expect(await dispatch()).toEqual({ sent: 0, failed: 3, skipped: 0 });
      const rows = await ctx.prisma.notification.findMany();
      expect(rows.map((r) => [r.kind, r.status, r.attempts]).sort()).toEqual([
        ['confirmed', 'PENDING', 1],
        ['dentist_new_request', 'PENDING', 1],
        ['request_received', 'PENDING', 1],
      ]);
      expect(ctx.email.sent).toEqual([]);
    });

    it('[CA-4.12] falha ao gravar a notificação: a transição responde sucesso e o log não traz dado pessoal', async () => {
      const spy = jest
        .spyOn(ctx.app.get(NotificationRepository), 'createMany')
        .mockRejectedValue(
          new Error('falha ao gravar Maria Silva maria@example.com'),
        );
      const { id } = await make('PENDING');
      const logs = captureLogs(ctx.app);
      try {
        await dentistPost(`/appointments/${id}/approve`, {}).expect(200);
      } finally {
        logs.restore();
      }
      expect(spy).toHaveBeenCalledTimes(1);
      expect(await statusOf(id)).toBe('CONFIRMED');
      expect(logs.text()).not.toContain('Maria Silva');
      expect(logs.text()).not.toContain(PATIENT);
    });
  });
});
