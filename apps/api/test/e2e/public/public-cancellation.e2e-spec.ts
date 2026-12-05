import { randomUUID } from 'node:crypto';
import type { ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import { AppointmentRepository } from '../../../src/scheduling/infra/appointment.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import {
  makeAppointment,
  makePatient,
  makeService,
  seedProfessional,
} from '../../support/factories';
import { ClockThrottlerStorage } from '../../support/throttler-storage';

// Este arquivo passa de 10 por minuto; o limite tem um teste próprio.
const noThrottle: ThrottlerStorage = {
  increment: () =>
    Promise.resolve({
      totalHits: 1,
      timeToExpire: 0,
      isBlocked: false,
      timeToBlockExpire: 0,
    }),
};

const LOOKUP = '/public/cancellation/lookup';
const CONFIRM = '/public/cancellation/confirm';

// Rotas públicas do link; "agora" = segunda 02/11 08:00, salvo onde o teste diz outra.
describe('Cancelamento pelo link (e2e)', () => {
  let ctx: TestApp;
  let professionalId: string;

  const now = clinicInstant('2026-11-02 08:00');
  const iso = (local: string) => clinicInstant(local).toISOString();

  beforeAll(async () => {
    ctx = await createTestApp({
      clock: new FixedClock(now),
      throttlerStorage: noThrottle,
    });
  });

  beforeEach(async () => {
    ctx.clock.current = now;
    await truncateAll(ctx.prisma);
    ({ professionalId } = await seedProfessional(ctx.prisma));
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  const post = (url: string, body: object) =>
    request(ctx.app.getHttpServer()).post(url).send(body);
  const rowOf = (id: string) =>
    ctx.prisma.appointment.findUniqueOrThrow({ where: { id } });
  const startsOn = async (date: string) => {
    const res = await request(ctx.app.getHttpServer())
      .get(`/public/availability?from=${date}&to=${date}`)
      .expect(200);
    const body = res.body as { days: { date: string; starts: string[] }[] };
    return body.days.find((d) => d.date === date)!.starts;
  };

  /** Segunda 09/11 09:00 (30 min), com procedimento, e-mail, telefone e observação. */
  const makeLinked = async (
    extra: Partial<Parameters<typeof makeAppointment>[1]> = {},
  ) => {
    const token = randomUUID().padEnd(43, 'k');
    // O nome do procedimento é único: um só por teste.
    const service =
      (await ctx.prisma.service.findFirst({ where: { name: 'Limpeza' } })) ??
      (await makeService(ctx.prisma, { professionalId, name: 'Limpeza' }));
    const patient = await makePatient(ctx.prisma, {
      name: 'Zuleica Cadastro',
      phone: `+55319${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
      email: 'cadastro.marcador@example.com',
    });
    const { id } = await makeAppointment(ctx.prisma, {
      professionalId,
      patientId: patient.id,
      serviceId: service.id,
      startAt: clinicInstant('2026-11-09 09:00'),
      createdAt: clinicInstant('2026-11-02 07:00'),
      status: 'PENDING',
      source: 'PUBLIC',
      contactName: 'Zuleica Contato',
      contactEmail: 'contato.marcador@example.com',
      notes: 'observacao-marcador',
      cancellationToken: token,
      ...extra,
    });
    return { id, token };
  };
  const view = (patch: object) => ({
    startAt: iso('2026-11-09 09:00'),
    endAt: iso('2026-11-09 09:30'),
    procedureName: 'Limpeza',
    ...patch,
  });

  describe('[RN-51] abrir não cancela, clicar cancela', () => {
    // CA-3.18: Dado o link de um PENDING (dentro do prazo) ou CONFIRMED futuro, quando o
    // paciente abre, então vê data, hora, procedimento e um botão; nada muda até clicar;
    // clicando, CANCELLED, cancelledBy = PATIENT, e o horário volta a ficar livre.
    it.each(['PENDING', 'CONFIRMED'] as const)(
      '[CA-3.18] %s futuro: lookup 200 sem gravar; confirm 200, PATIENT e horário livre',
      async (status) => {
        const a = await makeLinked({ status });
        const before = await rowOf(a.id);
        expect(await startsOn('2026-11-09')).not.toContain(
          iso('2026-11-09 09:00'),
        );

        const looked = await post(LOOKUP, { token: a.token });
        expect(looked.status).toBe(200);
        expect(looked.body).toEqual(view({ status, canCancel: true }));
        expect(await rowOf(a.id)).toEqual(before);
        expect(await ctx.prisma.appointmentEvent.count()).toBe(0);

        const done = await post(CONFIRM, { token: a.token });
        expect(done.status).toBe(200);
        expect(done.body).toEqual({
          status: 'CANCELLED',
          cancelReason: 'PATIENT',
        });
        expect(await rowOf(a.id)).toMatchObject({
          status: 'CANCELLED',
          cancelledBy: 'PATIENT',
          cancelReason: 'PATIENT',
          closedAt: now,
        });
        expect(await ctx.prisma.appointmentEvent.count()).toBe(1);
        expect(await startsOn('2026-11-09')).toContain(iso('2026-11-09 09:00'));
        // O link continua valendo para mostrar o estado (spec 10.4).
        const after = await post(LOOKUP, { token: a.token });
        expect(after.body).toEqual(
          view({
            status: 'CANCELLED',
            cancelReason: 'PATIENT',
            canCancel: false,
          }),
        );
      },
    );

    it('[CA-3.18] não há GET que cancele: GET em lookup e confirm → 404, nada muda', async () => {
      const a = await makeLinked();
      for (const url of [LOOKUP, CONFIRM]) {
        await request(ctx.app.getHttpServer())
          .get(`${url}?token=${a.token}`)
          .expect(404);
      }
      expect((await rowOf(a.id)).status).toBe('PENDING');
    });
  });

  describe('[RN-50] depois da hora ou já encerrado', () => {
    type State = {
      extra: Partial<Parameters<typeof makeAppointment>[1]>;
      cancelled?: {
        cancelledBy: 'PATIENT' | 'DENTIST' | 'SYSTEM';
        cancelReason: 'PATIENT' | 'DENTIST' | 'APPROVAL_TIMEOUT';
      };
      at: string;
      shown: { status: string; cancelReason?: string };
      stored: string;
    };
    const AFTER = '2026-11-09 10:00';
    const BEFORE = '2026-11-02 08:00';
    const STATES: [string, State][] = [
      [
        'confirmado começando agora',
        {
          extra: { status: 'CONFIRMED' },
          at: '2026-11-09 09:00',
          shown: { status: 'CONFIRMED' },
          stored: 'CONFIRMED',
        },
      ],
      [
        'confirmado já passado',
        {
          extra: { status: 'CONFIRMED' },
          at: AFTER,
          shown: { status: 'CONFIRMED' },
          stored: 'CONFIRMED',
        },
      ],
      [
        'concluído',
        {
          extra: { status: 'COMPLETED' },
          at: AFTER,
          shown: { status: 'COMPLETED' },
          stored: 'COMPLETED',
        },
      ],
      [
        'falta',
        {
          extra: { status: 'NO_SHOW' },
          at: AFTER,
          shown: { status: 'NO_SHOW' },
          stored: 'NO_SHOW',
        },
      ],
      [
        'cancelado pelo paciente',
        {
          extra: { status: 'CANCELLED' },
          cancelled: { cancelledBy: 'PATIENT', cancelReason: 'PATIENT' },
          at: BEFORE,
          shown: { status: 'CANCELLED', cancelReason: 'PATIENT' },
          stored: 'CANCELLED',
        },
      ],
      [
        'cancelado pela dentista',
        {
          extra: { status: 'CANCELLED' },
          cancelled: { cancelledBy: 'DENTIST', cancelReason: 'DENTIST' },
          at: BEFORE,
          shown: { status: 'CANCELLED', cancelReason: 'DENTIST' },
          stored: 'CANCELLED',
        },
      ],
      [
        'cancelado pelo job',
        {
          extra: { status: 'CANCELLED' },
          cancelled: {
            cancelledBy: 'SYSTEM',
            cancelReason: 'APPROVAL_TIMEOUT',
          },
          at: AFTER,
          shown: { status: 'CANCELLED', cancelReason: 'APPROVAL_TIMEOUT' },
          stored: 'CANCELLED',
        },
      ],
      [
        'recusado',
        {
          extra: { status: 'REJECTED' },
          at: BEFORE,
          shown: { status: 'REJECTED' },
          stored: 'REJECTED',
        },
      ],
      [
        'expirado',
        {
          extra: { status: 'EXPIRED' },
          at: AFTER,
          shown: { status: 'EXPIRED' },
          stored: 'EXPIRED',
        },
      ],
      [
        'pedido em cima da hora já começado, sem o job',
        {
          extra: {
            status: 'PENDING',
            createdAt: clinicInstant('2026-11-08 10:00'),
          },
          at: AFTER,
          shown: { status: 'EXPIRED' },
          stored: 'PENDING',
        },
      ],
    ];

    // CA-3.19: Dado o link de um agendamento que já começou, já cancelado, recusado ou
    // expirado, então a página mostra o estado e não oferece cancelar; o POST direto
    // também recusa.
    it.each(STATES)(
      '[CA-3.19] %s: lookup mostra o estado sem botão; confirm 409 INVALID_STATE, nada muda',
      async (_label, s) => {
        const a = await makeLinked(s.extra);
        if (s.cancelled) {
          await ctx.prisma.appointment.update({
            where: { id: a.id },
            data: s.cancelled,
          });
        }
        ctx.clock.current = clinicInstant(s.at);
        const before = await rowOf(a.id);

        const looked = await post(LOOKUP, { token: a.token });
        expect(looked.status).toBe(200);
        expect(looked.body).toEqual(view({ ...s.shown, canCancel: false }));

        const refused = await post(CONFIRM, { token: a.token });
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ code: 'INVALID_STATE' });
        if (s.shown.status === s.stored) {
          expect(refused.body).toMatchObject({
            details: { currentStatus: s.stored },
          });
        }
        expect(await rowOf(a.id)).toEqual(before);
        expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
      },
    );
  });

  describe('[RN-54] pendente com prazo vencido', () => {
    // CA-3.28: pedido da CA-3.13 (sábado 07/11 10:00 → segunda 09/11 08:00).
    const makeCa328 = () =>
      makeLinked({
        startAt: clinicInstant('2026-11-09 08:00'),
        createdAt: clinicInstant('2026-11-07 10:00'),
      });
    const view328 = (patch: object) => ({
      startAt: iso('2026-11-09 08:00'),
      endAt: iso('2026-11-09 08:30'),
      procedureName: 'Limpeza',
      ...patch,
    });

    it('[CA-3.28] lookup 08/11 08:02 → cancelado por falta de aprovação, sem botão, banco intacto', async () => {
      const a = await makeCa328();
      ctx.clock.current = clinicInstant('2026-11-08 08:02');
      const before = await rowOf(a.id);
      const res = await post(LOOKUP, { token: a.token });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(
        view328({
          status: 'CANCELLED',
          cancelReason: 'APPROVAL_TIMEOUT',
          canCancel: false,
        }),
      );
      expect(await rowOf(a.id)).toEqual(before);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
    });

    it('[CA-3.28] página aberta às 07:59, clique às 08:02 → SYSTEM + APPROVAL_TIMEOUT e a página segue igual', async () => {
      const a = await makeCa328();
      ctx.clock.current = clinicInstant('2026-11-08 07:59');
      const open = await post(LOOKUP, { token: a.token });
      expect(open.body).toEqual(
        view328({ status: 'PENDING', canCancel: true }),
      );

      ctx.clock.current = clinicInstant('2026-11-08 08:02');
      const res = await post(CONFIRM, { token: a.token });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        status: 'CANCELLED',
        cancelReason: 'APPROVAL_TIMEOUT',
      });
      expect(await rowOf(a.id)).toMatchObject({
        status: 'CANCELLED',
        cancelledBy: 'SYSTEM',
        cancelReason: 'APPROVAL_TIMEOUT',
      });
      const audit = await ctx.prisma.appointmentEvent.findMany();
      expect(audit.map((e) => e.actor)).toEqual(['SYSTEM']);
      const after = await post(LOOKUP, { token: a.token });
      expect(after.body).toEqual(
        view328({
          status: 'CANCELLED',
          cancelReason: 'APPROVAL_TIMEOUT',
          canCancel: false,
        }),
      );
    });
  });

  describe('[RN-50] link inválido', () => {
    // CA-3.20: Dado um token inexistente, malformado ou de um agendamento já expurgado,
    // então a resposta é a mesma "link inválido" (404 INVALID_LINK, corpo idêntico);
    // malformado segue o mesmo caminho do inexistente, em vez de virar 400.
    it.each([LOOKUP, CONFIRM])(
      '[CA-3.20] %s: inexistente, malformado e expurgado → 404 INVALID_LINK com corpo idêntico, pela mesma busca',
      async (url) => {
        const purged = await makeLinked({ status: 'REJECTED' });
        await ctx.prisma.appointment.delete({ where: { id: purged.id } });
        const alive = await makeLinked();
        const tokens = [
          'a'.repeat(43), // inexistente
          'x',
          ' ',
          '../../etc/passwd',
          "' OR 1=1 --",
          'ç✓ não é base64url',
          'abc\u0000def',
          '\ud800', // surrogate alto solto
          'ab\udc00cd', // surrogate baixo solto
          'z'.repeat(256),
          alive.token.slice(0, 20), // truncado
          `${alive.token} `,
          purged.token,
        ];
        const find = jest.spyOn(
          ctx.app.get(AppointmentRepository),
          'findByCancellationToken',
        );
        const bodies: unknown[] = [];
        for (const token of tokens) {
          const res = await post(url, { token });
          expect([token, res.status]).toEqual([token, 404]);
          bodies.push(res.body);
        }
        const first = bodies[0] as Record<string, unknown>;
        expect(first).toEqual({
          statusCode: 404,
          error: 'Not Found',
          code: 'INVALID_LINK',
          message: expect.any(String),
        });
        for (const b of bodies) expect(b).toEqual(first);
        // Byte nulo e surrogate solto não existem no banco: podem ser barrados antes da
        // busca ou não, mas todos os outros passam pela mesma função (sem validar formato).
        const searched = find.mock.calls.map((c) => c[2]);
        const storable = tokens.filter(
          (t) => !t.includes('\u0000') && !/\p{Cs}/u.test(t),
        );
        for (const token of storable) {
          expect(searched).toContain(token);
        }
        expect((await rowOf(alive.id)).status).toBe('PENDING');
        expect(await ctx.prisma.appointmentEvent.count()).toBe(0);
      },
    );

    // CA-3.20: o DTO não valida o formato além de "texto de até 256 caracteres".
    it.each<[string, object]>([
      ['sem token', {}],
      ['vazio', { token: '' }],
      ['257 caracteres', { token: 'a'.repeat(257) }],
      ['número', { token: 123 }],
      ['lista', { token: ['a'] }],
      ['campo extra', { token: 'a', extra: 1 }],
    ])('[CA-3.20] corpo fora do contrato (%s) → 400', async (_label, body) => {
      for (const url of [LOOKUP, CONFIRM]) {
        const res = await post(url, body);
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      }
    });
  });

  describe('[RN-51] a resposta não traz dado de contato', () => {
    // CA-3.21: a página de cancelamento não mostra telefone, e-mail nem observação.
    it('[CA-3.21] lookup, confirm e a recusa não trazem nome, telefone, e-mail, observação nem ids', async () => {
      const a = await makeLinked({ status: 'CONFIRMED' });
      const row = await rowOf(a.id);
      const patient = await ctx.prisma.patient.findUniqueOrThrow({
        where: { id: row.patientId },
      });
      const looked = await post(LOOKUP, { token: a.token });
      const done = await post(CONFIRM, { token: a.token });
      const again = await post(CONFIRM, { token: a.token });
      expect([looked.status, done.status, again.status]).toEqual([
        200, 200, 409,
      ]);
      expect(Object.keys(looked.body as object).sort()).toEqual(
        ['canCancel', 'endAt', 'procedureName', 'startAt', 'status'].sort(),
      );
      expect(Object.keys(done.body as object).sort()).toEqual([
        'cancelReason',
        'status',
      ]);
      const text = [looked.text, done.text, again.text].join('\n');
      for (const secret of [
        'Zuleica',
        'marcador',
        patient.phone.slice(-8),
        a.token,
        a.id,
        patient.id,
      ]) {
        expect(text).not.toContain(secret);
      }
    });
  });
});

// Limite global das restrições da fatia: 10/min por IP em cada rota do link.
describe('Rate limit do cancelamento pelo link (e2e)', () => {
  let ctx: TestApp;
  const clock = new FixedClock(clinicInstant('2026-11-02 08:00'));

  beforeAll(async () => {
    ctx = await createTestApp({
      clock,
      throttlerStorage: new ClockThrottlerStorage(clock),
    });
    await truncateAll(ctx.prisma);
    await seedProfessional(ctx.prisma);
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  it.each([LOOKUP, CONFIRM])('%s: o 11º no mesmo minuto → 429', async (url) => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await request(ctx.app.getHttpServer())
        .post(url)
        .set('X-Forwarded-For', '203.0.113.50')
        .send({ token: 'inexistente' });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([...Array<number>(10).fill(404), 429]);
  });
});
