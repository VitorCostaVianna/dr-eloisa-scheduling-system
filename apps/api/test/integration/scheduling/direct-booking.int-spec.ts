import { randomUUID } from 'node:crypto';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import {
  DirectBookingService,
  type AppointmentView,
} from '../../../src/scheduling/application/direct-booking.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { toAppointmentDto } from '../../../src/scheduling/http/presenters/appointment.presenter';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makePatient,
  makeService,
  seedProfessional,
} from '../../support/factories';

// Caso de uso real (T2) contra o Postgres de teste; "agora" = segunda 09/11 08:00.
describe('Marcação direta (T2) — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let booking: DirectBookingService;
  let professionalId: string;

  const now = clinicInstant('2026-11-09 08:00');
  const iso = (local: string) => clinicInstant(local).toISOString();

  /** Rejeição como valor: o teste afirma sobre o erro, não só que lançou. */
  const failureOf = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => null,
      (e: unknown) => e,
    );

  const confirmedEvents = (events: ReturnType<typeof captureEvents>) =>
    events.list().filter((e) => e.name === AppointmentEvents.Confirmed);

  /** O DTO que o cliente recebe: o controller aplica o mesmo presenter ao retorno. */
  const asDto = (view: AppointmentView) =>
    toAppointmentDto(
      view.appointment,
      view.patient,
      view.procedureName,
      view.now,
    );

  // Captura restaurada no afterEach: não vaza para o próximo teste se uma asserção falhar.
  let captured: ReturnType<typeof captureEvents> | null = null;
  const capture = () => (captured = captureEvents(ctx.app));

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    booking = ctx.app.get(DirectBookingService);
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

  describe('[RN-30] marcação direta', () => {
    // CA-2.1: Dado telefone novo, quando a dentista marca "Maria", (11) 98888-7777, sem
    // e-mail, segunda 09/11 10:00, procedimento de 30 min, então existe um Patient com
    // telefone +5511988887777 e e-mail nulo, e um agendamento CONFIRMED, source = DENTIST,
    // 10:00–10:30, confirmedAt preenchido, cancellationToken nulo.
    it('[CA-2.1] Maria, (11) 98888-7777, sem e-mail, seg 09/11 10:00, 30 min → Patient novo e CONFIRMED/DENTIST 10:00–10:30', async () => {
      // Dado
      const service = await makeService(prisma, {
        professionalId,
        name: 'Limpeza',
        durationMinutes: 30,
      });
      const events = capture();
      // Quando
      const dto = asDto(
        await booking.create(professionalId, {
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 10:00'),
          serviceId: service.id,
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: true,
        }),
      );
      // Então: paciente
      const patients = await prisma.patient.findMany();
      expect(patients).toHaveLength(1);
      expect(patients[0]).toMatchObject({
        name: 'Maria',
        phone: '+5511988887777',
        email: null,
      });
      // Então: agendamento
      const rows = await prisma.appointment.findMany();
      expect(rows).toHaveLength(1);
      const row = rows[0];
      expect(row).toMatchObject({
        id: dto.id,
        professionalId,
        patientId: patients[0].id,
        serviceId: service.id,
        status: 'CONFIRMED',
        source: 'DENTIST',
        contactName: 'Maria',
        contactEmail: null,
        notes: null,
        cancellationToken: null,
      });
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 10:00'));
      expect(row.endAt).toEqual(clinicInstant('2026-11-09 10:30'));
      expect(row.confirmedAt).toEqual(now);
      // Então: trilha de auditoria (um AppointmentEvent, sem status de origem)
      const audit = await prisma.appointmentEvent.findMany();
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        appointmentId: row.id,
        type: 'CONFIRMED',
        actor: 'DENTIST',
        fromStatus: null,
        toStatus: 'CONFIRMED',
      });
      // Então: um evento de domínio, sem dado pessoal; sem e-mail não há aviso
      const emitted = confirmedEvents(events);
      expect(emitted).toHaveLength(1);
      expect(emitted[0].payload).toEqual({
        appointmentId: row.id,
        auditEventId: audit[0].id,
        occurredAt: now.toISOString(),
        actor: 'DENTIST',
        via: 'DIRECT',
        notifyPatient: false,
      });
      const serialized = JSON.stringify(emitted[0].payload);
      for (const pii of ['Maria', '98888', '+5511988887777']) {
        expect(serialized).not.toContain(pii);
      }
      // Então: resposta do caso de uso
      expect(dto).toMatchObject({
        status: 'CONFIRMED',
        source: 'DENTIST',
        startAt: iso('2026-11-09 10:00'),
        endAt: iso('2026-11-09 10:30'),
        confirmedAt: now.toISOString(),
        patient: { id: patients[0].id, phone: '+5511988887777', email: null },
      });
      expect(dto).not.toHaveProperty('cancellationToken');
    });

    it('com e-mail maria@x.com → token de cancelamento base64url de 43 chars e notifyPatient true no evento', async () => {
      // Dado
      const service = await makeService(prisma, {
        professionalId,
        durationMinutes: 30,
      });
      const events = capture();
      // Quando
      await booking.create(professionalId, {
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        serviceId: service.id,
        name: 'Maria',
        phone: '(11) 98888-7777',
        email: 'maria@x.com',
        notifyPatient: true,
      });
      // Então
      const row = await prisma.appointment.findFirstOrThrow();
      expect(row.contactEmail).toBe('maria@x.com');
      expect(row.cancellationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const patient = await prisma.patient.findFirstOrThrow();
      expect(patient.email).toBe('maria@x.com');
      const emitted = confirmedEvents(events);
      expect(emitted).toHaveLength(1);
      expect(emitted[0].payload).toMatchObject({
        via: 'DIRECT',
        notifyPatient: true,
      });
      expect(JSON.stringify(emitted[0].payload)).not.toContain('maria@x.com');
      expect(JSON.stringify(emitted[0].payload)).not.toContain(
        row.cancellationToken,
      );
    });

    it('com e-mail e caixa "avisar" desmarcada (RN-37) → notifyPatient false no evento', async () => {
      // Dado
      const events = capture();
      // Quando
      await booking.create(professionalId, {
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        email: 'maria@x.com',
        notifyPatient: false,
      });
      // Então
      const emitted = confirmedEvents(events);
      expect(emitted).toHaveLength(1);
      expect(emitted[0].payload).toMatchObject({ notifyPatient: false });
    });
  });

  describe('[RN-15] deduplicação por telefone', () => {
    // CA-2.2: Dado um paciente com telefone +5511988887777, quando a dentista digita
    // 11988887777 numa nova marcação, então o sistema encontra o paciente existente e não
    // cria outro.
    it('[CA-2.2] paciente +5511988887777 existente; marcar com 11988887777 → reaproveita sem alterar o cadastro', async () => {
      // Dado
      const existing = await makePatient(prisma, {
        phone: '+5511988887777',
        name: 'Maria Antiga',
        email: 'antiga@x.com',
      });
      // Quando
      const dto = asDto(
        await booking.create(professionalId, {
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 10:00'),
          durationMinutes: 30,
          name: 'Maria Nova',
          phone: '11988887777',
          email: 'nova@x.com',
          notifyPatient: false,
        }),
      );
      // Então
      expect(await prisma.patient.count()).toBe(1);
      const patient = await prisma.patient.findUniqueOrThrow({
        where: { id: existing.id },
      });
      expect(patient).toMatchObject({
        name: 'Maria Antiga',
        phone: '+5511988887777',
        email: 'antiga@x.com',
      });
      const row = await prisma.appointment.findFirstOrThrow();
      expect(row).toMatchObject({
        patientId: existing.id,
        contactName: 'Maria Nova',
        contactEmail: 'nova@x.com',
      });
      expect(dto.patient).toEqual({
        id: existing.id,
        name: 'Maria Antiga',
        phone: '+5511988887777',
        email: 'antiga@x.com',
      });
      expect(dto.patientDiffers).toEqual({ name: true, email: true });
    });

    // Foco da revisão, item 2: o mesmo número em formatações diferentes é o mesmo Patient.
    it('cinco formatações do mesmo celular → um único Patient +5511988887777', async () => {
      // Dado
      const formats: [string, string][] = [
        ['(11) 98888-7777', '2026-11-09 10:00'],
        ['11988887777', '2026-11-09 10:30'],
        ['+55 11 98888-7777', '2026-11-09 11:00'],
        ['+5511988887777', '2026-11-09 11:30'],
        ['11 98888 7777', '2026-11-09 12:00'],
      ];
      // Quando
      for (const [phone, start] of formats) {
        await booking.create(professionalId, {
          idempotencyKey: randomUUID(),
          startAt: iso(start),
          durationMinutes: 30,
          name: 'Maria',
          phone,
          notifyPatient: false,
        });
      }
      // Então
      const patients = await prisma.patient.findMany();
      expect(patients).toHaveLength(1);
      expect(patients[0].phone).toBe('+5511988887777');
      const rows = await prisma.appointment.findMany();
      expect(rows).toHaveLength(5);
      expect(rows.every((r) => r.patientId === patients[0].id)).toBe(true);
    });

    it('telefone fixo (31) 3222-1234 → Patient +553132221234', async () => {
      // Quando
      await booking.create(professionalId, {
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
        name: 'Clínica Parceira',
        phone: '(31) 3222-1234',
        notifyPatient: false,
      });
      // Então
      const patient = await prisma.patient.findFirstOrThrow();
      expect(patient.phone).toBe('+553132221234');
    });

    it('telefone inválido no caso de uso → VALIDATION_FAILED {fields:[phone]} e nada criado', async () => {
      // Dado
      const patientsBefore = await prisma.patient.count();
      const appointmentsBefore = await prisma.appointment.count();
      // Quando
      const err = await failureOf(
        booking.create(professionalId, {
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 10:00'),
          durationMinutes: 30,
          name: 'Maria',
          phone: '1234',
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('VALIDATION_FAILED');
      expect((err as DomainError).details).toEqual({ fields: ['phone'] });
      expect(await prisma.patient.count()).toBe(patientsBefore);
      expect(await prisma.appointment.count()).toBe(appointmentsBefore);
    });
  });

  describe('[RN-33] nunca sobrepor', () => {
    // CA-2.3: Dado um CONFIRMED 09:00–10:00, quando ela marca outro 09:30–10:00, então 409
    // com o agendamento conflitante (horário e nome) e nada é criado.
    it('[CA-2.3] CONFIRMED 09:00–10:00 de Ana; marcar 09:30–10:00 → APPOINTMENT_OVERLAP com o conflitante e nada criado', async () => {
      // Dado
      const ana = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 60,
        status: 'CONFIRMED',
        contactName: 'Ana',
      });
      const appointmentsBefore = await prisma.appointment.count();
      const patientsBefore = await prisma.patient.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando: telefone novo, para provar que o Patient criado também sofre rollback
      const err = await failureOf(
        booking.create(professionalId, {
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 09:30'),
          durationMinutes: 30,
          name: 'Bruna',
          phone: '(31) 97777-6666',
          notifyPatient: true,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('APPOINTMENT_OVERLAP');
      // Comparado como sai no HTTP (JSON): Date e string ISO viram o mesmo texto.
      expect(JSON.parse(JSON.stringify((err as DomainError).details))).toEqual({
        conflicts: [
          {
            id: ana.id,
            startAt: iso('2026-11-09 09:00'),
            endAt: iso('2026-11-09 10:00'),
            patientName: 'Ana',
            status: 'CONFIRMED',
          },
        ],
      });
      expect(await prisma.appointment.count()).toBe(appointmentsBefore);
      expect(await prisma.patient.count()).toBe(patientsBefore);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(events.list()).toEqual([]);
    });
  });

  describe('[RN-17] idempotência', () => {
    // CA-2.16: Dado uma marcação direta enviada duas vezes com a mesma idempotencyKey (duplo
    // clique), então existe um só agendamento e as duas respostas são iguais; sem
    // idempotencyKey, 400; mesma chave com outro horário, 422.
    it('[CA-2.16] mesma chave e mesmo corpo em paralelo → um agendamento, respostas iguais, um AppointmentEvent, um evento', async () => {
      // Dado
      const events = capture();
      const request = {
        idempotencyKey: randomUUID(),
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        email: 'maria@x.com',
        notifyPatient: true,
      };
      // Quando: duplo clique (sem await individual)
      const settled = await Promise.allSettled([
        booking.create(professionalId, { ...request }),
        booking.create(professionalId, { ...request }),
      ]);
      // Então
      expect(settled.map((s) => s.status)).toEqual(['fulfilled', 'fulfilled']);
      const [first, second] = settled.map((s) =>
        s.status === 'fulfilled' ? asDto(s.value) : null,
      );
      expect(second).toEqual(first);
      expect(await prisma.appointment.count()).toBe(1);
      expect(await prisma.patient.count()).toBe(1);
      expect(await prisma.appointmentEvent.count()).toBe(1);
      expect(confirmedEvents(events)).toHaveLength(1);
    });

    it('[CA-2.16] mesma chave com outro horário (11:00) → IDEMPOTENCY_KEY_REUSED e nada criado', async () => {
      // Dado
      const idempotencyKey = randomUUID();
      await booking.create(professionalId, {
        idempotencyKey,
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: false,
      });
      const appointmentsBefore = await prisma.appointment.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando
      const err = await failureOf(
        booking.create(professionalId, {
          idempotencyKey,
          startAt: iso('2026-11-09 11:00'),
          durationMinutes: 30,
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await prisma.appointment.count()).toBe(appointmentsBefore);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(events.list()).toEqual([]);
      const row = await prisma.appointment.findFirstOrThrow();
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 10:00'));
    });

    it('repetição sequencial com a mesma chave (telefone em outra formatação) → mesma resposta, sem novo evento', async () => {
      // Dado
      const idempotencyKey = randomUUID();
      const first = asDto(
        await booking.create(professionalId, {
          idempotencyKey,
          startAt: iso('2026-11-09 10:00'),
          durationMinutes: 30,
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: false,
        }),
      );
      const events = capture();
      // Quando: "mesmo conteúdo" compara o telefone já em E.164 (arquitetura §2.7)
      const second = asDto(
        await booking.create(professionalId, {
          idempotencyKey,
          startAt: iso('2026-11-09 10:00'),
          durationMinutes: 30,
          name: 'Maria',
          phone: '11988887777',
          notifyPatient: false,
        }),
      );
      // Então
      expect(second).toEqual(first);
      expect(await prisma.appointment.count()).toBe(1);
      expect(await prisma.appointmentEvent.count()).toBe(1);
      expect(events.list()).toEqual([]);
    });

    // RN-17: "Repetir a mesma chave com o mesmo conteúdo devolve o mesmo agendamento
    // (mesma resposta, sem criar outro, sem reenviar e-mail). Mesma chave com conteúdo
    // diferente → 422." A repetição é tratada antes da guarda de passado (RN-35): um
    // retry que chega depois do início ainda recebe o original.
    it('mesma chave e mesmo corpo depois do início (08:10 marcado às 08:00, repetido às 08:20) → mesmo agendamento, sem START_IN_PAST e sem novo evento', async () => {
      // Dado: marcado às 08:00 para 08:10
      const idempotencyKey = randomUUID();
      const request = {
        idempotencyKey,
        startAt: iso('2026-11-09 08:10'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        email: 'maria@x.com',
        notifyPatient: true,
      };
      const first = await booking.create(professionalId, { ...request });
      ctx.clock.current = clinicInstant('2026-11-09 08:20');
      const appointmentsBefore = await prisma.appointment.count();
      const patientsBefore = await prisma.patient.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando: o retry chega às 08:20, depois do início
      const second = await booking.create(professionalId, { ...request });
      // Então: a mesma resposta que o original apresentado no mesmo instante (allowedActions
      // depende do "agora"), sem nada novo
      expect(second.appointment.id).toBe(first.appointment.id);
      expect(second.now).toEqual(clinicInstant('2026-11-09 08:20'));
      expect(asDto(second)).toEqual(asDto({ ...first, now: second.now }));
      expect(appointmentsBefore).toBe(1);
      expect(await prisma.appointment.count()).toBe(appointmentsBefore);
      expect(await prisma.patient.count()).toBe(patientsBefore);
      expect(auditBefore).toBe(1);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(events.list()).toEqual([]);
    });

    it('mesma chave e corpo diferente (11:00) depois do início → IDEMPOTENCY_KEY_REUSED e nada criado', async () => {
      // Dado: marcado às 08:00 para 08:10
      const idempotencyKey = randomUUID();
      await booking.create(professionalId, {
        idempotencyKey,
        startAt: iso('2026-11-09 08:10'),
        durationMinutes: 30,
        name: 'Maria',
        phone: '(11) 98888-7777',
        notifyPatient: false,
      });
      ctx.clock.current = clinicInstant('2026-11-09 08:20');
      const appointmentsBefore = await prisma.appointment.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando: às 08:20, mesma chave com outro horário
      const err = await failureOf(
        booking.create(professionalId, {
          idempotencyKey,
          startAt: iso('2026-11-09 11:00'),
          durationMinutes: 30,
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await prisma.appointment.count()).toBe(appointmentsBefore);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(events.list()).toEqual([]);
      const row = await prisma.appointment.findFirstOrThrow();
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 08:10'));
    });

    it('chave nova com início no passado (08:10 às 08:20) → START_IN_PAST e nada criado', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 08:20');
      const appointmentsBefore = await prisma.appointment.count();
      const patientsBefore = await prisma.patient.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando
      const err = await failureOf(
        booking.create(professionalId, {
          idempotencyKey: randomUUID(),
          startAt: iso('2026-11-09 08:10'),
          durationMinutes: 30,
          name: 'Maria',
          phone: '(11) 98888-7777',
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('START_IN_PAST');
      expect(await prisma.appointment.count()).toBe(appointmentsBefore);
      expect(await prisma.patient.count()).toBe(patientsBefore);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(events.list()).toEqual([]);
    });
  });
});
