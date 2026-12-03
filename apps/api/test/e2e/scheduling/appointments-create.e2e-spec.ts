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

// Marcação direta, prévia e busca de paciente pela API; "agora" = segunda 09/11 08:00.
describe('Marcação direta, prévia e busca de paciente (e2e)', () => {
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
    await ctx.prisma.holidayOverride.deleteMany();
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  const http = () => request(ctx.app.getHttpServer());
  const create = (body: object) =>
    http().post('/appointments').set('Cookie', cookie).send(body);
  const preview = (body: object) =>
    http().post('/appointments/preview').set('Cookie', cookie).send(body);
  const lookup = (body: object) =>
    http().post('/patients/lookup').set('Cookie', cookie).send(body);

  describe('[RN-30] marcação direta', () => {
    // CA-2.1: Dado telefone novo, quando a dentista marca "Maria", (11) 98888-7777, sem
    // e-mail, segunda 09/11 10:00, procedimento de 30 min, então existe um Patient com
    // telefone +5511988887777 e e-mail nulo, e um agendamento CONFIRMED, source = DENTIST,
    // 10:00–10:30, confirmedAt preenchido, cancellationToken nulo.
    it('[CA-2.1] POST /appointments → 201 com AppointmentDto CONFIRMED/DENTIST 10:00–10:30, sem cancellationToken', async () => {
      // Dado
      const service = await makeService(ctx.prisma, {
        professionalId,
        name: 'Limpeza',
        durationMinutes: 30,
      });
      // Quando
      const res = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        serviceId: service.id,
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: true,
      });
      // Então
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        status: 'CONFIRMED',
        source: 'DENTIST',
        startAt: iso('2026-11-09 10:00'),
        endAt: iso('2026-11-09 10:30'),
        serviceId: service.id,
        procedureName: 'Limpeza',
        contactName: 'Maria',
        contactEmail: null,
        notes: null,
        patient: {
          id: expect.any(String),
          name: 'Maria',
          phone: '+5511988887777',
          email: null,
        },
        patientDiffers: { name: false, email: false },
        confirmedAt: now.toISOString(),
        cancelledBy: null,
        cancelReason: null,
        closedAt: null,
        allowedActions: ['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT'],
      });
      const row = await ctx.prisma.appointment.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(row.cancellationToken).toBeNull();
      const patient = await ctx.prisma.patient.findUniqueOrThrow({
        where: { id: res.body.patient.id },
      });
      expect(patient).toMatchObject({ phone: '+5511988887777', email: null });
    });

    it('com e-mail o token é gerado no banco, mas nunca volta no corpo', async () => {
      // Quando
      const res = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        name: 'Maria',
        phone: '(11) 98888-7777',
        email: 'maria@x.com',
        notifyPatient: true,
      });
      // Então
      expect(res.status).toBe(201);
      const row = await ctx.prisma.appointment.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(row.cancellationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(res.body).not.toHaveProperty('cancellationToken');
      expect(JSON.stringify(res.body)).not.toContain(row.cancellationToken);
    });

    it('sem procedimento e sem duração → 30 min (padrão da RN-30)', async () => {
      const res = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: false,
      });
      expect(res.status).toBe(201);
      expect(res.body.endAt).toBe(iso('2026-11-09 10:30'));
      expect(res.body.serviceId).toBeNull();
      expect(res.body.procedureName).toBeNull();
    });

    // Decisão 4: com procedimento, a duração pode ser outra (passos de 15, ≤ 480).
    it('procedimento de 30 min com durationMinutes 45 → 10:00–10:45', async () => {
      const service = await makeService(ctx.prisma, {
        professionalId,
        durationMinutes: 30,
      });
      const res = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        serviceId: service.id,
        durationMinutes: 45,
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: false,
      });
      expect(res.status).toBe(201);
      expect(res.body.endAt).toBe(iso('2026-11-09 10:45'));
    });

    // Foco da revisão, item 1: duração manual fora da regra → 422, nunca 400/500.
    describe('duração manual (passos de 15, 15..480)', () => {
      it.each([0, 10, 25, 495, -15, 30.5])(
        'durationMinutes %p → 422 INVALID_DURATION na marcação e na prévia, nada criado',
        async (durationMinutes) => {
          const before = await ctx.prisma.appointment.count();
          const created = await create({
            idempotencyKey: randomUUID(),
            startAt: iso('2026-11-09 10:00'),
            durationMinutes,
            name: 'Maria',
            phone: '(11) 98888-7777',
            notifyPatient: false,
          });
          expect(created.status).toBe(422);
          expect(created.body.code).toBe('INVALID_DURATION');
          expect(await ctx.prisma.appointment.count()).toBe(before);
          const previewed = await preview({
            startAt: iso('2026-11-09 10:00'),
            durationMinutes,
          });
          expect(previewed.status).toBe(422);
          expect(previewed.body.code).toBe('INVALID_DURATION');
        },
      );

      it.each([
        [15, '2026-11-09 10:15'],
        [480, '2026-11-09 18:00'],
      ])('durationMinutes %p → 201', async (durationMinutes, end) => {
        const res = await create({
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 10:00'),
          durationMinutes,
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: false,
        });
        expect(res.status).toBe(201);
        expect(res.body.endAt).toBe(iso(end));
      });
    });

    describe('procedimento indisponível', () => {
      it('serviceId desativado → 422 PROCEDURE_INACTIVE, nada criado', async () => {
        const service = await makeService(ctx.prisma, {
          professionalId,
          active: false,
        });
        const before = await ctx.prisma.appointment.count();
        const res = await create({
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 10:00'),
          serviceId: service.id,
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: false,
        });
        expect(res.status).toBe(422);
        expect(res.body.code).toBe('PROCEDURE_INACTIVE');
        expect(await ctx.prisma.appointment.count()).toBe(before);
      });

      it('serviceId inexistente → 422 PROCEDURE_INACTIVE, nada criado', async () => {
        const before = await ctx.prisma.appointment.count();
        const res = await create({
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 10:00'),
          serviceId: randomUUID(),
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: false,
        });
        expect(res.status).toBe(422);
        expect(res.body.code).toBe('PROCEDURE_INACTIVE');
        expect(await ctx.prisma.appointment.count()).toBe(before);
      });
    });

    // professionalId nunca vem do cliente; status/source também não (forbidNonWhitelisted).
    it.each([
      ['professionalId', '00000000-0000-4000-8000-000000000000'],
      ['status', 'PENDING'],
      ['source', 'PUBLIC'],
    ])(
      'corpo com %s → 400 VALIDATION_FAILED só com esse campo, nada criado',
      async (field, value) => {
        const before = await ctx.prisma.appointment.count();
        const res = await create({
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 10:00'),
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: false,
          [field]: value,
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details.fields).toEqual([field]);
        expect(await ctx.prisma.appointment.count()).toBe(before);
      },
    );
  });

  describe('[RN-11] validação de contato', () => {
    // Foco da revisão, item 2: número inválido → 400 com fields [phone] e nenhum Patient.
    it.each(['1234', '+1 202 555 0100', '', '(11) 9888'])(
      'telefone %p → 400 VALIDATION_FAILED fields [phone], nenhum Patient criado',
      async (phone) => {
        const patientsBefore = await ctx.prisma.patient.count();
        const res = await create({
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 10:00'),
          name: 'Maria',
          phone,
          notifyPatient: false,
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details.fields).toEqual(['phone']);
        expect(await ctx.prisma.patient.count()).toBe(patientsBefore);
        expect(await ctx.prisma.appointment.count()).toBe(0);
      },
    );

    // Foco da revisão, item 3: caractere de controle → 400, só o nome do campo em details.
    it.each([
      ['name', { name: 'Ma\u0007ria' }],
      ['name', { name: 'Maria\r\nSilva' }],
      ['notes', { notes: 'obs\u0000secreta' }],
      ['email', { email: 'maria@x.com\r\n' }],
    ])(
      'controle em %s → 400 VALIDATION_FAILED, nada criado',
      async (field, override) => {
        const res = await create({
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 10:00'),
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: false,
          ...override,
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details.fields).toEqual([field]);
        expect(JSON.stringify(res.body)).not.toContain('secreta');
        expect(await ctx.prisma.appointment.count()).toBe(0);
      },
    );

    // Decisão 3: a observação aceita quebra de linha (CRLF normalizado para LF).
    it('notes com quebra de linha → 201, CRLF gravado como LF', async () => {
      const res = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        name: 'Maria',
        phone: '(11) 98888-7777',
        notes: 'linha 1\r\nlinha 2\nlinha 3',
        notifyPatient: false,
      });
      expect(res.status).toBe(201);
      expect(res.body.notes).toBe('linha 1\nlinha 2\nlinha 3');
      const row = await ctx.prisma.appointment.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(row.notes).toBe('linha 1\nlinha 2\nlinha 3');
    });

    it('notes com 500 caracteres → 201, gravado inteiro', async () => {
      const notes = 'a'.repeat(500);
      const res = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        name: 'Maria',
        phone: '(11) 98888-7777',
        notes,
        notifyPatient: false,
      });
      expect(res.status).toBe(201);
      expect(res.body.notes).toBe(notes);
      const row = await ctx.prisma.appointment.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(row.notes).toBe(notes);
    });

    it('notes com 501 caracteres → 400 VALIDATION_FAILED fields [notes], nada criado', async () => {
      const appointmentsBefore = await ctx.prisma.appointment.count();
      const patientsBefore = await ctx.prisma.patient.count();
      const res = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        name: 'Maria',
        phone: '(11) 98888-7777',
        notes: 'a'.repeat(501),
        notifyPatient: false,
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toEqual(['notes']);
      expect(await ctx.prisma.appointment.count()).toBe(appointmentsBefore);
      expect(await ctx.prisma.patient.count()).toBe(patientsBefore);
    });
  });

  describe('[RN-30] professionalId nunca vem do cliente (prévia e busca)', () => {
    it('POST /appointments/preview com professionalId → 400 VALIDATION_FAILED só com esse campo', async () => {
      const res = await preview({
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
        professionalId: randomUUID(),
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toEqual(['professionalId']);
    });

    it('POST /patients/lookup com professionalId → 400 VALIDATION_FAILED só com esse campo', async () => {
      const res = await lookup({
        phone: '(11) 98888-7777',
        professionalId: randomUUID(),
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toEqual(['professionalId']);
    });
  });

  describe('[RN-15] deduplicação por telefone', () => {
    // CA-2.2: Dado um paciente com telefone +5511988887777, quando a dentista digita
    // 11988887777 numa nova marcação, então o sistema encontra o paciente existente e não
    // cria outro.
    it('[CA-2.2] POST /patients/lookup com 11988887777 → o paciente existente', async () => {
      // Dado
      const existing = await makePatient(ctx.prisma, {
        phone: '+5511988887777',
        name: 'Maria Antiga',
        email: 'antiga@x.com',
      });
      // Quando
      const res = await lookup({ phone: '11988887777' });
      // Então
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        patient: {
          id: existing.id,
          name: 'Maria Antiga',
          phone: '+5511988887777',
          email: 'antiga@x.com',
        },
      });
    });

    it('[CA-2.2] POST /patients/lookup com telefone sem cadastro → { patient: null }', async () => {
      // Dado
      await makePatient(ctx.prisma, { phone: '+5511988887777' });
      // Quando
      const res = await lookup({ phone: '(31) 99999-0000' });
      // Então
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ patient: null });
    });

    it('[CA-2.2] marcar com 11988887777 sobre paciente existente → mesmo Patient, nenhum outro criado', async () => {
      // Dado
      const existing = await makePatient(ctx.prisma, {
        phone: '+5511988887777',
        name: 'Maria Antiga',
        email: 'antiga@x.com',
      });
      // Quando
      const res = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        name: 'Maria Nova',
        phone: '11988887777',
        email: 'nova@x.com',
        notifyPatient: false,
      });
      // Então
      expect(res.status).toBe(201);
      expect(res.body.patient).toEqual({
        id: existing.id,
        name: 'Maria Antiga',
        phone: '+5511988887777',
        email: 'antiga@x.com',
      });
      expect(res.body.contactName).toBe('Maria Nova');
      expect(res.body.contactEmail).toBe('nova@x.com');
      expect(await ctx.prisma.patient.count()).toBe(1);
    });

    it.each(['1234', '', '(11) 9888'])(
      'POST /patients/lookup com telefone %p → 400 VALIDATION_FAILED fields [phone]',
      async (phone) => {
        const res = await lookup({ phone });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.details.fields).toEqual(['phone']);
      },
    );

    // Foco da revisão, item 2 (camada E): formatações do mesmo número → um Patient.
    it('cinco formatações do mesmo celular → um Patient +5511988887777; fixo → +553132221234', async () => {
      const formats: [string, string][] = [
        ['(11) 98888-7777', '2026-11-09 10:00'],
        ['11988887777', '2026-11-09 10:30'],
        ['+55 11 98888-7777', '2026-11-09 11:00'],
        ['+5511988887777', '2026-11-09 11:30'],
        ['11 98888 7777', '2026-11-09 12:00'],
      ];
      for (const [phone, start] of formats) {
        const res = await create({
          idempotencyKey: randomUUID(),
          startAt: iso(start),
          name: 'Maria',
          phone,
          notifyPatient: false,
        });
        expect(res.status).toBe(201);
        expect(res.body.patient.phone).toBe('+5511988887777');
      }
      expect(await ctx.prisma.patient.count()).toBe(1);
      const landline = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 13:00'),
        name: 'Clínica Parceira',
        phone: '(31) 3222-1234',
        notifyPatient: false,
      });
      expect(landline.status).toBe(201);
      expect(landline.body.patient.phone).toBe('+553132221234');
    });
  });

  describe('[RN-33] nunca sobrepor', () => {
    // CA-2.3: Dado um CONFIRMED 09:00–10:00, quando ela marca outro 09:30–10:00, então 409
    // com o agendamento conflitante (horário e nome) e nada é criado.
    it('[CA-2.3] marcar 09:30–10:00 sobre CONFIRMED 09:00–10:00 de Ana → 409 APPOINTMENT_OVERLAP com horário e nome', async () => {
      // Dado
      const anaPatient = await makePatient(ctx.prisma, {
        phone: '+5531988881111',
        name: 'Ana',
        email: 'ana@x.com',
      });
      const ana = await makeAppointment(ctx.prisma, {
        professionalId,
        patientId: anaPatient.id,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 60,
        status: 'CONFIRMED',
        contactName: 'Ana',
        contactEmail: 'ana@x.com',
        notes: 'observacao-da-ana',
      });
      const appointmentsBefore = await ctx.prisma.appointment.count();
      const patientsBefore = await ctx.prisma.patient.count();
      // Quando
      const res = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 09:30'),
        durationMinutes: 30,
        name: 'Bruna',
        phone: '(31) 97777-6666',
        notifyPatient: false,
      });
      // Então
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('APPOINTMENT_OVERLAP');
      expect(res.body.details.conflicts).toEqual([
        {
          id: ana.id,
          startAt: iso('2026-11-09 09:00'),
          endAt: iso('2026-11-09 10:00'),
          patientName: 'Ana',
          status: 'CONFIRMED',
        },
      ]);
      expect(res.body.details.conflicts[0].patientName).toBe('Ana');
      // Só horário e nome: nunca telefone, e-mail ou observação (CLAUDE.md §4.1).
      const serialized = JSON.stringify(res.body);
      for (const pii of ['ana@x.com', '988881111', 'observacao-da-ana']) {
        expect(serialized).not.toContain(pii);
      }
      expect(await ctx.prisma.appointment.count()).toBe(appointmentsBefore);
      expect(await ctx.prisma.patient.count()).toBe(patientsBefore);
    });

    it('prévia 09:30 sobre Ana 09:00–10:00 lista o conflito; com excludeAppointmentId dela, não', async () => {
      // Dado
      const ana = await makeAppointment(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 60,
        status: 'CONFIRMED',
        contactName: 'Ana',
      });
      // Quando
      const withConflict = await preview({
        startAt: iso('2026-11-09 09:30'),
        durationMinutes: 30,
      });
      const excluded = await preview({
        startAt: iso('2026-11-09 09:30'),
        durationMinutes: 30,
        excludeAppointmentId: ana.id,
      });
      // Então
      expect(withConflict.status).toBe(200);
      expect(withConflict.body.conflicts).toEqual([
        {
          id: ana.id,
          startAt: iso('2026-11-09 09:00'),
          endAt: iso('2026-11-09 10:00'),
          patientName: 'Ana',
          status: 'CONFIRMED',
        },
      ]);
      expect(excluded.status).toBe(200);
      expect(excluded.body.conflicts).toEqual([]);
    });
  });

  describe('[RN-34] encaixe avisa mas permite', () => {
    it('prévia seg 09/11 10:00 (dentro da faixa, sem nada) → sem aviso e sem conflito', async () => {
      const res = await preview({
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        startAt: iso('2026-11-09 10:00'),
        endAt: iso('2026-11-09 10:30'),
        warnings: [],
        conflicts: [],
      });
    });

    // CA-2.5: Dado segunda 09/11, quando ela marca às 11:30 (almoço), às 07:00, às 17:30,
    // num sábado, em 20/11 (feriado) ou dentro de um bloqueio, então é aceito (encaixe,
    // RN-34) e a tela mostrou o aviso correspondente antes de salvar.
    // (Camada E: a prévia traz o aviso e o POST aceita. O "antes de salvar" é da tela.)
    it.each<[string, string, string, object[]]>([
      [
        'seg 09/11 11:30 (almoço)',
        '2026-11-09 11:30',
        '2026-11-09 12:00',
        [{ kind: 'OUTSIDE_WORKING_HOURS' }],
      ],
      [
        'seg 09/11 07:00',
        '2026-11-09 07:00',
        '2026-11-09 07:30',
        [{ kind: 'OUTSIDE_WORKING_HOURS' }],
      ],
      [
        'seg 09/11 17:30',
        '2026-11-09 17:30',
        '2026-11-09 18:00',
        [{ kind: 'OUTSIDE_WORKING_HOURS' }],
      ],
      [
        'sáb 14/11 10:00',
        '2026-11-14 10:00',
        '2026-11-14 10:30',
        [{ kind: 'OUTSIDE_WORKING_HOURS' }],
      ],
      [
        'sex 20/11 09:00 (feriado)',
        '2026-11-20 09:00',
        '2026-11-20 09:30',
        [
          {
            kind: 'HOLIDAY',
            holidayName: 'Dia Nacional de Zumbi e da Consciência Negra',
          },
        ],
      ],
    ])(
      '[CA-2.5] %s → prévia com o aviso e POST 201',
      async (_name, start, end, warnings) => {
        // Dado: "agora" antes das 07:00 para o caso das 07:00 ainda ser futuro
        ctx.clock.current = clinicInstant('2026-11-09 06:00');
        // Quando
        const previewed = await preview({
          startAt: iso(start),
          durationMinutes: 30,
        });
        const created = await create({
          idempotencyKey: randomUUID(),
          startAt: iso(start),
          durationMinutes: 30,
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: false,
        });
        // Então
        expect(previewed.status).toBe(200);
        expect(previewed.body).toEqual({
          startAt: iso(start),
          endAt: iso(end),
          warnings,
          conflicts: [],
        });
        expect(created.status).toBe(201);
        expect(created.body.status).toBe('CONFIRMED');
        expect(created.body.startAt).toBe(iso(start));
      },
    );

    it('[CA-2.5] seg 09/11 09:00 dentro do bloqueio 08:30–10:00 → prévia IN_BLOCK e POST 201', async () => {
      // Dado
      const block = await makeBlock(ctx.prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 08:30'),
        endAt: clinicInstant('2026-11-09 10:00'),
        reason: 'Curso',
      });
      // Quando
      const previewed = await preview({
        startAt: iso('2026-11-09 09:00'),
        durationMinutes: 30,
      });
      const created = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 09:00'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: false,
      });
      // Então
      expect(previewed.status).toBe(200);
      expect(previewed.body).toEqual({
        startAt: iso('2026-11-09 09:00'),
        endAt: iso('2026-11-09 09:30'),
        warnings: [
          {
            kind: 'IN_BLOCK',
            blockId: block.id,
            reason: 'Curso',
            startAt: iso('2026-11-09 08:30'),
            endAt: iso('2026-11-09 10:00'),
          },
        ],
        conflicts: [],
      });
      expect(created.status).toBe(201);
      expect(created.body.status).toBe('CONFIRMED');
    });
  });

  describe('[RN-35] sem passado', () => {
    // CA-2.8: Dado um agendamento com início no passado, quando ela tenta movê-lo ou criar um
    // novo com início no passado (mesmo 1 minuto atrás), então 422 (RN-35).
    // (Parte "criar" aqui; "mover" é da Tarefa 5.)
    it('[CA-2.8] criar com início 1 minuto atrás (07:59) → 422 START_IN_PAST, nada criado', async () => {
      const before = await ctx.prisma.appointment.count();
      const res = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 07:59'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: false,
      });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('START_IN_PAST');
      expect(await ctx.prisma.appointment.count()).toBe(before);
      expect(await ctx.prisma.patient.count()).toBe(0);
    });

    it('[CA-2.8] prévia com início 1 minuto atrás (07:59) → 422 START_IN_PAST', async () => {
      const res = await preview({
        startAt: iso('2026-11-09 07:59'),
        durationMinutes: 30,
      });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('START_IN_PAST');
    });

    // Decisão 2: início exatamente "agora" conta como passado.
    it('início exatamente agora (08:00) → 422 START_IN_PAST na marcação e na prévia', async () => {
      const created = await create({
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 08:00'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: false,
      });
      expect(created.status).toBe(422);
      expect(created.body.code).toBe('START_IN_PAST');
      const previewed = await preview({
        startAt: iso('2026-11-09 08:00'),
        durationMinutes: 30,
      });
      expect(previewed.status).toBe(422);
      expect(previewed.body.code).toBe('START_IN_PAST');
      expect(await ctx.prisma.appointment.count()).toBe(0);
    });
  });

  describe('[RN-17] idempotência', () => {
    // CA-2.16: Dado uma marcação direta enviada duas vezes com a mesma idempotencyKey (duplo
    // clique), então existe um só agendamento e as duas respostas são iguais; sem
    // idempotencyKey, 400; mesma chave com outro horário, 422.
    it('[CA-2.16] sem idempotencyKey → 400 VALIDATION_FAILED com fields contendo idempotencyKey, nada criado', async () => {
      const res = await create({
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: false,
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.fields).toContain('idempotencyKey');
      expect(await ctx.prisma.appointment.count()).toBe(0);
    });

    it('[CA-2.16] dois POST iguais com a mesma chave → 201 e corpos iguais, um agendamento, um evento', async () => {
      // Dado
      const events = captureEvents(ctx.app);
      const body = {
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        email: 'maria@x.com',
        notifyPatient: true,
      };
      // Quando
      const first = await create(body);
      const second = await create(body);
      // Então
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.body).toEqual(first.body);
      expect(await ctx.prisma.appointment.count()).toBe(1);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(1);
      expect(
        events.list().filter((e) => e.name === AppointmentEvents.Confirmed),
      ).toHaveLength(1);
      events.restore();
    });

    it('[CA-2.16] mesma chave com outro horário → 422 IDEMPOTENCY_KEY_REUSED, nada criado', async () => {
      // Dado
      const idempotencyKey = randomUUID();
      const first = await create({
        idempotencyKey,
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: false,
      });
      expect(first.status).toBe(201);
      // Quando
      const res = await create({
        idempotencyKey,
        startAt: iso('2026-11-09 11:00'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: false,
      });
      // Então
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await ctx.prisma.appointment.count()).toBe(1);
      expect(await ctx.prisma.appointmentEvent.count()).toBe(1);
    });
  });
});
