import { randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import request from 'supertest';
import type { PublicBookingRequest } from '@sistema-agendamento/shared-types';
import { CLINIC_TIME_ZONE } from '../../../src/common/time/clinic-time';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import type { FakeCaptchaVerifier } from '../../../src/scheduling/infra/captcha/fake-captcha-verifier';
import { createTestApp, type TestApp } from '../../support/app';
import { BASE_NOW, clinicInstant } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makeBlock,
  makeHolidayOverride,
  makePatient,
  makeService,
  seedProfessional,
} from '../../support/factories';
import { makePublicBookingBody } from '../../support/public-booking';

// Relógio: BASE_NOW = domingo 01/11/2026 12:00 (clínica). 09/11 é segunda; 02/11 é Finados.
describe('Pedido público (e2e)', () => {
  let ctx: TestApp;
  let professionalId: string;
  let captured: ReturnType<typeof captureEvents> | null = null;
  let ips = 0;

  const iso = (local: string) => clinicInstant(local).toISOString();
  const MONDAY_10 = iso('2026-11-09 10:00');
  const RESPONSE_KEYS = [
    'cancellationToken',
    'endAt',
    'id',
    'startAt',
    'status',
  ];
  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const TOKEN = /^[A-Za-z0-9_-]{43}$/;
  const SLOT_UNAVAILABLE_BODY = {
    statusCode: 409,
    error: 'Conflict',
    code: 'SLOT_UNAVAILABLE',
    message: 'Esse horário não está disponível.',
  };
  const CAPTCHA_FAILED_BODY = {
    statusCode: 422,
    error: 'Unprocessable Entity',
    code: 'CAPTCHA_FAILED',
    message: 'Não foi possível validar a verificação anti-robô.',
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    await truncateAll(ctx.prisma);
    ({ professionalId } = await seedProfessional(ctx.prisma));
  });

  beforeEach(async () => {
    ctx.clock.current = BASE_NOW;
    await ctx.prisma.appointmentEvent.deleteMany();
    await ctx.prisma.appointment.deleteMany();
    await ctx.prisma.patient.deleteMany();
    await ctx.prisma.service.deleteMany();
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

  /** IP próprio a cada envio: o limite de 2/min da rota não pode contaminar os testes. */
  const nextIp = () => {
    ips += 1;
    return `198.18.${ips >> 8}.${ips & 255}`;
  };
  const send = (payload: object) =>
    request(ctx.app.getHttpServer())
      .post('/public/appointments')
      .set('X-Forwarded-For', nextIp())
      .send(payload);
  const body = (p: Partial<PublicBookingRequest> = {}): PublicBookingRequest =>
    makePublicBookingBody({ startAt: MONDAY_10, ...p });
  const counts = async () => ({
    appointments: await ctx.prisma.appointment.count(),
    patients: await ctx.prisma.patient.count(),
    events: await ctx.prisma.appointmentEvent.count(),
  });
  const NOTHING = { appointments: 0, patients: 0, events: 0 };
  const captchaCalls = () => (ctx.captcha as FakeCaptchaVerifier).tokens.length;
  const pendingFor = async (phone: string, ...starts: string[]) => {
    const patient = await makePatient(ctx.prisma, { phone });
    for (const s of starts) {
      await makeAppointment(ctx.prisma, {
        professionalId,
        patientId: patient.id,
        startAt: clinicInstant(s),
        status: 'PENDING',
        source: 'PUBLIC',
        createdAt: BASE_NOW,
      });
    }
  };

  describe('[RN-12] o pedido nasce PENDING', () => {
    // CA-3.2: Dado nome, telefone, e-mail válidos e um horário livre, quando envia, então
    // existe um PENDING com source = PUBLIC, contactName/contactEmail iguais ao digitado,
    // token de 43 caracteres base64url [...].
    it('[CA-3.2] 201 com PENDING/PUBLIC, contato como digitado e token de 43 caracteres', async () => {
      captured = captureEvents(ctx.app);
      // Quando
      const res = await send(
        body({
          name: 'Maria Silva',
          phone: '(31) 98888-7777',
          email: 'maria@example.com',
          notes: 'Prefiro de manhã.\nObrigada.',
        }),
      );
      // Então
      expect(res.status).toBe(201);
      expect(Object.keys(res.body as object).sort()).toEqual(RESPONSE_KEYS);
      expect(res.body).toEqual({
        id: expect.stringMatching(UUID),
        status: 'PENDING',
        startAt: MONDAY_10,
        endAt: iso('2026-11-09 10:30'),
        cancellationToken: expect.stringMatching(TOKEN),
      });
      expect(await counts()).toEqual({
        appointments: 1,
        patients: 1,
        events: 1,
      });
      const row = await ctx.prisma.appointment.findUniqueOrThrow({
        where: { id: res.body.id },
        include: { patient: true },
      });
      expect(row).toMatchObject({
        professionalId,
        status: 'PENDING',
        source: 'PUBLIC',
        serviceId: null,
        contactName: 'Maria Silva',
        contactEmail: 'maria@example.com',
        notes: 'Prefiro de manhã.\nObrigada.',
        cancellationToken: res.body.cancellationToken,
        createdAt: BASE_NOW,
        confirmedAt: null,
        closedAt: null,
      });
      expect(row.patient).toMatchObject({
        phone: '+5531988887777',
        name: 'Maria Silva',
        email: 'maria@example.com',
      });
      const event = await ctx.prisma.appointmentEvent.findFirstOrThrow();
      expect(event).toMatchObject({
        appointmentId: res.body.id,
        type: 'REQUESTED',
        actor: 'PATIENT',
        fromStatus: null,
        toStatus: 'PENDING',
      });
      expect(captured.list()).toEqual([
        {
          name: AppointmentEvents.Requested,
          payload: {
            appointmentId: res.body.id,
            auditEventId: event.id,
            occurredAt: BASE_NOW.toISOString(),
            actor: 'PATIENT',
          },
        },
      ]);
    });

    it('falha de um listener de appointment.requested não desfaz o pedido nem vira erro', async () => {
      const emitter = ctx.app.get(EventEmitter2);
      let calls = 0;
      const listener = (): void => {
        calls += 1;
        throw new Error('listener quebrado');
      };
      emitter.on(AppointmentEvents.Requested, listener);
      try {
        const res = await send(body());
        expect(res.status).toBe(201);
        expect(calls).toBe(1);
        expect(await ctx.prisma.appointment.count()).toBe(1);
      } finally {
        emitter.off(AppointmentEvents.Requested, listener);
      }
    });
  });

  describe('[RN-11] validação do formulário', () => {
    // CA-3.3: Dado o formulário sem e-mail, ou com e-mail inválido, ou nome com 1
    // caractere, ou observação com 501 caracteres, então 400 e nada é criado.
    it.each([
      ['sem e-mail', { email: undefined }, 'email'],
      ['e-mail inválido', { email: 'maria@' }, 'email'],
      ['nome com 1 caractere', { name: 'M' }, 'name'],
      ['nome com 1 caractere depois do trim', { name: '  M   ' }, 'name'],
      ['observação com 501 caracteres', { notes: 'a'.repeat(501) }, 'notes'],
    ])('[CA-3.3] %s → 400 e nada é criado', async (_label, patch, field) => {
      expect(await counts()).toEqual(NOTHING);
      const res = await send({ ...body(), ...patch });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toContain(field);
      expect(await counts()).toEqual(NOTHING);
    });

    it('[CA-3.3] controle: nome com 2 caracteres depois do trim e observação com 500 → 201', async () => {
      const res = await send(body({ name: '  Jo  ', notes: 'a'.repeat(500) }));
      expect(res.status).toBe(201);
      const row = await ctx.prisma.appointment.findFirstOrThrow();
      expect(row.contactName).toBe('Jo');
      expect(row.notes).toBe('a'.repeat(500));
    });

    // RN-11: o limite do nome vale após o trim, então os espaços das pontas não contam.
    it.each([
      ['100 caracteres', 'a'.repeat(100), '  '],
      ['2 caracteres', 'Jo', ' '.repeat(60)],
    ])(
      'nome de %s cercado de espaços → 201 e gravado sem eles',
      async (_label, name, padding) => {
        const res = await send(body({ name: `${padding}${name}${padding}` }));
        expect(res.status).toBe(201);
        const row = await ctx.prisma.appointment.findFirstOrThrow({
          include: { patient: true },
        });
        expect(row.contactName).toBe(name);
        expect(row.patient.name).toBe(name);
      },
    );

    it.each([
      ['1 caractere', 'M'],
      ['101 caracteres', 'a'.repeat(101)],
    ])(
      'nome de %s cercado de muitos espaços → 400 e nada é criado',
      async (_label, name) => {
        const padding = ' '.repeat(60);
        const res = await send(body({ name: `${padding}${name}${padding}` }));
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details.fields).toContain('name');
        expect(await counts()).toEqual(NOTHING);
      },
    );

    it.each([
      ['durationMinutes', { durationMinutes: 60 }],
      ['professionalId', { professionalId: randomUUID() }],
      ['status', { status: 'CONFIRMED' }],
    ])('campo forjado %s → 400 e nada é criado', async (_l, patch) => {
      const res = await send({ ...body(), ...patch });
      expect(res.status).toBe(400);
      expect(await counts()).toEqual(NOTHING);
    });
  });

  describe('[RN-13] pendente ocupa o horário', () => {
    // CA-3.4: Dado um pedido PENDING na segunda 10:00–10:30, quando outro visitante
    // consulta a disponibilidade, então 10:00 não aparece (RN-13).
    it('[CA-3.4] depois do pedido das 10:00, a disponibilidade de segunda não tem 10:00', async () => {
      await send(body()).expect(201);
      const res = await request(ctx.app.getHttpServer()).get(
        '/public/availability?from=2026-11-09&to=2026-11-09',
      );
      expect(res.status).toBe(200);
      expect(res.body.days).toEqual([
        {
          date: '2026-11-09',
          starts: [
            '08:00',
            '08:30',
            '09:00',
            '09:30',
            '10:30',
            '13:30',
            '14:00',
            '14:30',
            '15:00',
            '15:30',
            '16:00',
            '16:30',
          ].map((t) => iso(`2026-11-09 ${t}`)),
        },
      ]);
    });
  });

  describe('[RN-19] um horário, um pedido', () => {
    // CA-3.5: Dado dois envios simultâneos para o mesmo horário com chaves de idempotência
    // diferentes, então exatamente um vira PENDING e o outro recebe 409 (concorrência real).
    it('[CA-3.5] dois POST simultâneos no mesmo horário → um 201, um 409, uma linha', async () => {
      // Quando
      const results = await Promise.allSettled([
        send(body({ phone: '(31) 98888-1001' })),
        send(body({ phone: '(31) 98888-1002' })),
      ]);
      // Então
      const responses = results.map((r) => {
        if (r.status === 'rejected') throw r.reason;
        return r.value;
      });
      expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(responses.find((r) => r.status === 409)!.body).toEqual(
        SLOT_UNAVAILABLE_BODY,
      );
      expect(await counts()).toEqual({
        appointments: 1,
        patients: 1,
        events: 1,
      });
      expect((await ctx.prisma.appointment.findFirstOrThrow()).status).toBe(
        'PENDING',
      );
    });
  });

  describe('[RN-17] idempotência', () => {
    // CA-3.6: Dado o mesmo envio repetido com a mesma idempotencyKey, então a segunda
    // resposta é igual à primeira (mesmo id, mesmo link) e existe um só agendamento.
    // Mesma chave com outro horário → 422.
    it('[CA-3.6] mesmo envio duas vezes → respostas iguais, uma linha, um evento, um aviso', async () => {
      captured = captureEvents(ctx.app);
      const payload = body();
      const first = await send(payload);
      const second = await send(payload);
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.body).toEqual(first.body);
      expect(await counts()).toEqual({
        appointments: 1,
        patients: 1,
        events: 1,
      });
      expect(
        captured.list().filter((e) => e.name === AppointmentEvents.Requested),
      ).toHaveLength(1);
    });

    it('[CA-3.6] mesmo conteúdo escrito de outro jeito (trim, formato do telefone) → mesma resposta', async () => {
      const payload = body();
      const first = await send(payload).expect(201);
      const second = await send({
        ...payload,
        name: '  Maria Silva ',
        phone: '+55 31 98888 7777',
      });
      expect(second.status).toBe(201);
      expect(second.body).toEqual(first.body);
      expect(await ctx.prisma.appointment.count()).toBe(1);
    });

    it.each<[string, Partial<PublicBookingRequest>]>([
      [
        'outro horário',
        { startAt: clinicInstant('2026-11-09 14:00').toISOString() },
      ],
      ['outro nome', { name: 'Marta Silva' }],
      ['outro telefone', { phone: '(31) 98888-1003' }],
      ['outro e-mail', { email: 'outra@example.com' }],
      ['outra observação', { notes: 'mudou' }],
    ])('[CA-3.6] mesma chave com %s → 422 e nada muda', async (_l, patch) => {
      const payload = body();
      await send(payload).expect(201);
      const before = await counts();
      const res = await send({ ...payload, ...patch });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await counts()).toEqual(before);
    });

    it('[CA-3.6] mesma chave com outro procedimento → 422', async () => {
      const service = await makeService(ctx.prisma, {
        professionalId,
        durationMinutes: 30,
      });
      const payload = body();
      await send(payload).expect(201);
      const res = await send({ ...payload, serviceId: service.id });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await ctx.prisma.appointment.count()).toBe(1);
    });

    it('[CA-3.6] a repetição vem antes do limite da RN-18: com 2 pendentes, repetir o 2º devolve o mesmo', async () => {
      await send(body()).expect(201);
      const payload = body({ startAt: iso('2026-11-09 14:00') });
      const second = await send(payload).expect(201);
      const retry = await send(payload);
      expect(retry.status).toBe(201);
      expect(retry.body).toEqual(second.body);
      expect(await ctx.prisma.appointment.count()).toBe(2);
    });

    // Foco da revisão 2: o token do Turnstile é de uso único.
    it('[CA-3.6] retry com o token de captcha já gasto (ou inválido) e a mesma chave → mesma resposta, sem consultar o captcha', async () => {
      const payload = body();
      const first = await send(payload).expect(201);
      const calls = captchaCalls();
      for (const captchaToken of [payload.captchaToken, 'ja-gasto', '']) {
        const retry = await send({ ...payload, captchaToken });
        expect(retry.status).toBe(201);
        expect(retry.body).toEqual(first.body);
      }
      expect(captchaCalls()).toBe(calls);
      expect(await ctx.prisma.appointment.count()).toBe(1);
    });

    it('chave reusada com outro conteúdo e captcha inválido → 422 da chave (a chave vem antes)', async () => {
      const payload = body();
      await send(payload).expect(201);
      const res = await send({
        ...payload,
        name: 'Outra Pessoa',
        captchaToken: 'ruim',
      });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });
  });

  describe('[RN-15] telefone conhecido sem sobrescrita', () => {
    // CA-3.7: Dado um telefone que já é paciente "Maria Silva" com e-mail a@x.com, quando
    // alguém pede com esse telefone, nome "Mari" e e-mail b@y.com, então o Patient
    // continua "Maria Silva"/a@x.com, o agendamento guarda "Mari"/b@y.com [...].
    it('[CA-3.7] Patient intocado; o agendamento guarda "Mari"/b@y.com', async () => {
      const patient = await makePatient(ctx.prisma, {
        phone: '+5531988887777',
        name: 'Maria Silva',
        email: 'a@x.com',
      });
      const before = await ctx.prisma.patient.findUniqueOrThrow({
        where: { id: patient.id },
      });
      const res = await send(
        body({ phone: '31988887777', name: 'Mari', email: 'b@y.com' }),
      );
      expect(res.status).toBe(201);
      expect(
        await ctx.prisma.patient.findUniqueOrThrow({
          where: { id: patient.id },
        }),
      ).toEqual(before);
      expect(await ctx.prisma.patient.count()).toBe(1);
      expect(
        await ctx.prisma.appointment.findUniqueOrThrow({
          where: { id: res.body.id },
        }),
      ).toMatchObject({
        patientId: patient.id,
        contactName: 'Mari',
        contactEmail: 'b@y.com',
      });
    });
  });

  describe('[RN-16] resposta não revela cadastro', () => {
    // CA-3.8: Dado um pedido bem-sucedido com telefone novo e outro com telefone existente
    // (com menos de 2 pendentes), então as respostas têm o mesmo status, formato e campos.
    it('[CA-3.8] telefone novo e existente: mesmo status e mesmas chaves, sem dado do cadastro', async () => {
      await pendingFor('+5531988881005', '2026-11-10 09:00');
      const fresh = await send(body({ phone: '(31) 98888-1004' }));
      const known = await send(
        body({ phone: '(31) 98888-1005', startAt: iso('2026-11-09 14:00') }),
      );
      expect(fresh.status).toBe(201);
      expect(known.status).toBe(fresh.status);
      expect(Object.keys(fresh.body as object).sort()).toEqual(RESPONSE_KEYS);
      expect(Object.keys(known.body as object).sort()).toEqual(RESPONSE_KEYS);
      const shape = (o: object) =>
        Object.entries(o)
          .map(([k, v]) => `${k}:${typeof v}`)
          .sort();
      expect(shape(known.body as object)).toEqual(shape(fresh.body as object));
      expect(JSON.stringify(known.body)).not.toContain('Paciente Teste');
    });
  });

  describe('[RN-18] no máximo 2 pedidos pendentes futuros por telefone', () => {
    // CA-3.9: Dado um telefone com 2 pedidos PENDING futuros, quando pede o 3º, então 422
    // com código BOOKING_NOT_ALLOWED e a mensagem genérica da RN-18. A resposta não contém
    // o telefone, a contagem, datas nem a palavra "pedido existente".
    it('[CA-3.9] 3º pedido → 422 BOOKING_NOT_ALLOWED genérico e nada é criado', async () => {
      await pendingFor(
        '+5531988887777',
        '2026-11-10 09:00',
        '2026-11-11 09:00',
      );
      const before = await counts();
      const res = await send(body({ phone: '31 98888-7777' }));
      expect(res.status).toBe(422);
      expect(res.body).toEqual({
        statusCode: 422,
        error: 'Unprocessable Entity',
        code: 'BOOKING_NOT_ALLOWED',
        message:
          'Não foi possível concluir seu pedido pelo site. Entre em contato com a clínica pelo telefone (31) 3000-0000.',
      });
      const text = JSON.stringify(res.body);
      expect(text).not.toMatch(/98888|7777/);
      expect(text).not.toMatch(/\b2\b|\bdois\b/i);
      expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}/);
      expect(text).not.toMatch(/pedidos? existentes?|pendente/i);
      expect(await counts()).toEqual(before);
    });

    it('[CA-3.9] pelo próprio fluxo: 1º e 2º passam, o 3º é recusado', async () => {
      await send(body()).expect(201);
      await send(body({ startAt: iso('2026-11-09 14:00') })).expect(201);
      const third = await send(body({ startAt: iso('2026-11-09 15:00') }));
      expect(third.status).toBe(422);
      expect(third.body.code).toBe('BOOKING_NOT_ALLOWED');
      expect(await ctx.prisma.appointment.count()).toBe(2);
    });

    it('não contam: pendente que já começou, confirmado, recusado, cancelado e expirado', async () => {
      const patient = await makePatient(ctx.prisma, {
        phone: '+5531988887777',
      });
      for (const [status, start] of [
        ['PENDING', '2026-10-26 09:00'],
        ['PENDING', '2026-11-10 09:00'],
        ['CONFIRMED', '2026-11-11 09:00'],
        ['REJECTED', '2026-11-12 09:00'],
        ['CANCELLED', '2026-11-13 09:00'],
        ['EXPIRED', '2026-11-16 09:00'],
      ] as const) {
        await makeAppointment(ctx.prisma, {
          professionalId,
          patientId: patient.id,
          startAt: clinicInstant(start),
          status,
        });
      }
      const res = await send(body());
      expect(res.status).toBe(201);
    });

    it('telefone no limite pedindo horário indisponível → SLOT_UNAVAILABLE (a busca vem antes do limite)', async () => {
      await pendingFor(
        '+5531988887777',
        '2026-11-10 09:00',
        '2026-11-11 09:00',
      );
      const res = await send(body({ startAt: iso('2026-11-09 12:00') }));
      expect(res.status).toBe(409);
      expect(res.body).toEqual(SLOT_UNAVAILABLE_BODY);
    });
  });

  describe('[RN-14] revalidação no servidor', () => {
    // CA-3.10: Dado o envio de um horário que não é livre (fora da grade, no almoço, num
    // feriado não desbloqueado, num bloqueio, no passado, ou com duração que não cabe),
    // mesmo forjando a requisição, então 409 SLOT_UNAVAILABLE, o mesmo corpo em todos os
    // casos (RN-19), e nada é criado (RN-14).
    type Arrange = () => Promise<Partial<PublicBookingRequest>>;
    const nothingElse: Arrange = () => Promise.resolve({});
    const cases: [string, string, Arrange][] = [
      ['fora da grade', '2026-11-09 10:15', nothingElse],
      ['no almoço', '2026-11-09 12:00', nothingElse],
      ['no fim de semana', '2026-11-08 10:00', nothingElse],
      ['num feriado não desbloqueado', '2026-11-02 10:00', nothingElse],
      [
        'num bloqueio',
        '2026-11-09 10:00',
        async () => {
          await makeBlock(ctx.prisma, {
            professionalId,
            startAt: clinicInstant('2026-11-09 10:00'),
            endAt: clinicInstant('2026-11-09 11:00'),
            reason: 'Congresso',
          });
          return {};
        },
      ],
      ['no passado', '2026-10-26 10:00', nothingElse],
      [
        'com duração que não cabe (60 min às 10:30)',
        '2026-11-09 10:30',
        async () => {
          const service = await makeService(ctx.prisma, {
            professionalId,
            durationMinutes: 60,
          });
          return { serviceId: service.id };
        },
      ],
      [
        'já ocupado',
        '2026-11-09 10:00',
        async () => {
          await makeAppointment(ctx.prisma, {
            professionalId,
            startAt: clinicInstant('2026-11-09 10:00'),
          });
          return {};
        },
      ],
    ];

    it.each(cases)(
      '[CA-3.10] horário %s → 409 SLOT_UNAVAILABLE com o mesmo corpo e nada criado',
      async (_label, local, arrange) => {
        const patch = await arrange();
        const before = await counts();
        const res = await send(body({ startAt: iso(local), ...patch }));
        expect(res.status).toBe(409);
        expect(res.body).toEqual(SLOT_UNAVAILABLE_BODY);
        expect(await counts()).toEqual(before);
      },
    );

    it('[CA-3.10] controle: o mesmo feriado desbloqueado aceita o pedido', async () => {
      await makeHolidayOverride(ctx.prisma, {
        professionalId,
        date: '2026-11-02',
      });
      const res = await send(body({ startAt: iso('2026-11-02 10:00') }));
      expect(res.status).toBe(201);
    });

    it('a duração vem do procedimento atual no banco', async () => {
      const service = await makeService(ctx.prisma, {
        professionalId,
        durationMinutes: 90,
      });
      const res = await send(
        body({ startAt: iso('2026-11-09 08:00'), serviceId: service.id }),
      );
      expect(res.status).toBe(201);
      expect(res.body.endAt).toBe(iso('2026-11-09 09:30'));
      expect((await ctx.prisma.appointment.findFirstOrThrow()).serviceId).toBe(
        service.id,
      );
    });

    it.each(['desativado', 'inexistente'])(
      'procedimento %s → 422 PROCEDURE_INACTIVE e nada criado',
      async (kind) => {
        const serviceId =
          kind === 'inexistente'
            ? randomUUID()
            : (
                await makeService(ctx.prisma, {
                  professionalId,
                  active: false,
                })
              ).id;
        const res = await send(body({ serviceId }));
        expect(res.status).toBe(422);
        expect(res.body.code).toBe('PROCEDURE_INACTIVE');
        expect(await counts()).toEqual(NOTHING);
      },
    );
  });

  describe('[RN-17] captcha e honeypot', () => {
    // CA-3.23: Dado o envio sem token de captcha válido, ou com o campo honeypot
    // preenchido, então o pedido é recusado (o honeypot com resposta de sucesso falsa, sem
    // criar nada).
    it.each([
      ['inválido', 'token-ruim'],
      ['vazio', ''],
    ])(
      '[CA-3.23] captcha %s → 422 CAPTCHA_FAILED e nada é criado',
      async (_l, captchaToken) => {
        captured = captureEvents(ctx.app);
        const res = await send(body({ captchaToken }));
        expect(res.status).toBe(422);
        expect(res.body).toEqual(CAPTCHA_FAILED_BODY);
        expect(await counts()).toEqual(NOTHING);
        expect(captured.list()).toEqual([]);
      },
    );

    it('[CA-3.23] sem o campo captchaToken → 400 e nada é criado', async () => {
      const res = await send({ ...body(), captchaToken: undefined });
      expect(res.status).toBe(400);
      expect(await counts()).toEqual(NOTHING);
    });

    it('[CA-3.23] honeypot preenchido → 201 falso com o mesmo formato, nada criado, captcha não consultado', async () => {
      captured = captureEvents(ctx.app);
      const calls = captchaCalls();
      const payload = body({ website: 'http://spam.example' });
      const first = await send(payload);
      const second = await send(payload);
      for (const res of [first, second]) {
        expect(res.status).toBe(201);
        expect(Object.keys(res.body as object).sort()).toEqual(RESPONSE_KEYS);
        expect(res.body).toEqual({
          id: expect.stringMatching(UUID),
          status: 'PENDING',
          startAt: MONDAY_10,
          endAt: iso('2026-11-09 10:30'),
          cancellationToken: expect.stringMatching(TOKEN),
        });
      }
      expect(second.body.id).not.toBe(first.body.id);
      expect(second.body.cancellationToken).not.toBe(
        first.body.cancellationToken,
      );
      expect(await counts()).toEqual(NOTHING);
      expect(captured.list()).toEqual([]);
      expect(captchaCalls()).toBe(calls);
    });

    it('[CA-3.23] honeypot vem antes de tudo: captcha ruim, horário passado e chave já usada → sucesso falso', async () => {
      const real = body();
      const created = await send(real).expect(201);
      const before = await counts();
      const reused = await send({ ...real, website: 'x' });
      const junk = await send(
        body({
          website: 'x',
          captchaToken: 'ruim',
          startAt: iso('2026-10-26 10:00'),
          serviceId: randomUUID(),
        }),
      );
      expect(reused.status).toBe(201);
      expect(reused.body.id).not.toBe(created.body.id);
      expect(reused.body.cancellationToken).not.toBe(
        created.body.cancellationToken,
      );
      expect(junk.status).toBe(201);
      expect(await counts()).toEqual(before);
    });

    it('honeypot com 256 caracteres ainda recebe o sucesso falso', async () => {
      const res = await send(body({ website: 'x'.repeat(256) }));
      expect(res.status).toBe(201);
      expect(await counts()).toEqual(NOTHING);
    });

    it('website com mais de 256 caracteres → 400 e nada é criado', async () => {
      const res = await send(body({ website: 'x'.repeat(257) }));
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toContain('website');
      expect(await counts()).toEqual(NOTHING);
    });
  });

  describe('[RN-13] disponibilidade pública sem vazamento (spec 10.3)', () => {
    // CA-3.25: Dado a resposta de GET /public/availability, então ela contém só inícios
    // livres; nenhuma informação sobre agendamentos, pacientes ou bloqueios (nem o motivo).
    it('[CA-3.25] com pendente e bloqueio: só as chaves do contrato e os inícios livres', async () => {
      const patient = await makePatient(ctx.prisma, {
        phone: '+5531988887777',
        name: 'Zulmira Sigilo',
        email: 'zulmira@sigilo.com',
      });
      await makeAppointment(ctx.prisma, {
        professionalId,
        patientId: patient.id,
        startAt: clinicInstant('2026-11-09 08:00'),
        durationMinutes: 180,
        status: 'PENDING',
        contactName: 'Zulmira Sigilo',
        notes: 'dor de dente',
      });
      await makeBlock(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 13:30'),
        endAt: clinicInstant('2026-11-09 16:00'),
        reason: 'Consulta médica',
      });
      const res = await request(ctx.app.getHttpServer()).get(
        '/public/availability?from=2026-11-09&to=2026-11-09',
      );
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        timeZone: CLINIC_TIME_ZONE,
        durationMinutes: 30,
        days: [
          {
            date: '2026-11-09',
            starts: [iso('2026-11-09 16:00'), iso('2026-11-09 16:30')],
          },
        ],
      });
      expect(JSON.stringify(res.body)).not.toMatch(
        /Zulmira|sigilo|98888|dor de dente|Consulta|PENDING/i,
      );
    });
  });
});
