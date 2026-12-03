import { randomUUID } from 'node:crypto';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import type { AppointmentView } from '../../../src/scheduling/application/direct-booking.service';
import { RescheduleAppointmentService } from '../../../src/scheduling/application/reschedule-appointment.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { toAppointmentDto } from '../../../src/scheduling/http/presenters/appointment.presenter';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makeService,
  seedProfessional,
} from '../../support/factories';

// Caso de uso real (T9) contra o Postgres de teste; "agora" = segunda 09/11 08:00.
describe('Remarcar e redimensionar (T9) — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let rescheduling: RescheduleAppointmentService;
  let professionalId: string;

  const now = clinicInstant('2026-11-09 08:00');
  const iso = (local: string) => clinicInstant(local).toISOString();

  /** Rejeição como valor: o teste afirma sobre o erro, não só que lançou. */
  const failureOf = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => null,
      (e: unknown) => e,
    );

  const rescheduledEvents = (events: ReturnType<typeof captureEvents>) =>
    events.list().filter((e) => e.name === AppointmentEvents.Rescheduled);

  /** O DTO que o cliente recebe: o controller aplica o mesmo presenter ao retorno. */
  const asDto = (view: AppointmentView) =>
    toAppointmentDto(
      view.appointment,
      view.patient,
      view.procedureName,
      view.now,
    );

  const rowOf = (id: string) =>
    prisma.appointment.findUniqueOrThrow({ where: { id } });

  // Captura restaurada no afterEach: não vaza para o próximo teste se uma asserção falhar.
  let captured: ReturnType<typeof captureEvents> | null = null;
  const capture = () => (captured = captureEvents(ctx.app));

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    rescheduling = ctx.app.get(RescheduleAppointmentService);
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

  describe('[RN-31] remarcar e redimensionar', () => {
    // CA-2.6: Dado um CONFIRMED 09:00–09:30, quando ela o arrasta para 15:00, então ele fica
    // 15:00–15:30, continua CONFIRMED, e há exatamente um AppointmentEvent rescheduled com
    // início/fim de antes e depois. Dado que ela só estica para 15:00–16:15, então o evento é
    // o mesmo tipo rescheduled.
    it('[CA-2.6] CONFIRMED 09:00–09:30 movido para 15:00 → 15:00–15:30 CONFIRMED, um RESCHEDULED; esticado para 16:15 → outro RESCHEDULED', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 30,
        status: 'CONFIRMED',
        contactName: 'Maria',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando: move para 15:00, mesma duração
      const moved = asDto(
        await rescheduling.reschedule(professionalId, a.id, {
          startAt: iso('2026-11-09 15:00'),
          durationMinutes: 30,
          notifyPatient: true,
        }),
      );
      // Então: agendamento
      const row = await rowOf(a.id);
      expect(row.status).toBe('CONFIRMED');
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 15:00'));
      expect(row.endAt).toEqual(clinicInstant('2026-11-09 15:30'));
      expect(row.serviceId).toBeNull();
      expect(row.confirmedAt).toEqual(before.confirmedAt);
      expect(row.contactName).toBe('Maria');
      // Então: exatamente um AppointmentEvent RESCHEDULED com antes e depois
      const audit = await prisma.appointmentEvent.findMany();
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        appointmentId: a.id,
        type: 'RESCHEDULED',
        actor: 'DENTIST',
        fromStatus: 'CONFIRMED',
        toStatus: 'CONFIRMED',
      });
      expect(audit[0].fromStartAt).toEqual(clinicInstant('2026-11-09 09:00'));
      expect(audit[0].fromEndAt).toEqual(clinicInstant('2026-11-09 09:30'));
      expect(audit[0].toStartAt).toEqual(clinicInstant('2026-11-09 15:00'));
      expect(audit[0].toEndAt).toEqual(clinicInstant('2026-11-09 15:30'));
      // Então: um evento de domínio, sem dado pessoal; sem e-mail não há aviso
      const emitted = rescheduledEvents(events);
      expect(emitted).toHaveLength(1);
      expect(emitted[0].payload).toEqual({
        appointmentId: a.id,
        auditEventId: audit[0].id,
        occurredAt: now.toISOString(),
        actor: 'DENTIST',
        from: {
          startAt: iso('2026-11-09 09:00'),
          endAt: iso('2026-11-09 09:30'),
        },
        to: {
          startAt: iso('2026-11-09 15:00'),
          endAt: iso('2026-11-09 15:30'),
        },
        notifyPatient: false,
      });
      expect(JSON.stringify(emitted[0].payload)).not.toContain('Maria');
      // Então: resposta do caso de uso
      expect(moved).toMatchObject({
        id: a.id,
        status: 'CONFIRMED',
        startAt: iso('2026-11-09 15:00'),
        endAt: iso('2026-11-09 15:30'),
      });

      // Quando: só estica para 15:00–16:15
      const stretched = asDto(
        await rescheduling.reschedule(professionalId, a.id, {
          startAt: iso('2026-11-09 15:00'),
          durationMinutes: 75,
          notifyPatient: true,
        }),
      );
      // Então
      const stretchedRow = await rowOf(a.id);
      expect(stretchedRow.status).toBe('CONFIRMED');
      expect(stretchedRow.startAt).toEqual(clinicInstant('2026-11-09 15:00'));
      expect(stretchedRow.endAt).toEqual(clinicInstant('2026-11-09 16:15'));
      expect(stretched).toMatchObject({
        startAt: iso('2026-11-09 15:00'),
        endAt: iso('2026-11-09 16:15'),
      });
      const allAudit = await prisma.appointmentEvent.findMany();
      expect(allAudit).toHaveLength(2);
      expect(allAudit.map((e) => e.type)).toEqual([
        'RESCHEDULED',
        'RESCHEDULED',
      ]);
      const second = allAudit.find((e) => e.id !== audit[0].id)!;
      expect(second.fromStartAt).toEqual(clinicInstant('2026-11-09 15:00'));
      expect(second.fromEndAt).toEqual(clinicInstant('2026-11-09 15:30'));
      expect(second.toStartAt).toEqual(clinicInstant('2026-11-09 15:00'));
      expect(second.toEndAt).toEqual(clinicInstant('2026-11-09 16:15'));
      expect(rescheduledEvents(events)).toHaveLength(2);
    });

    // RN-37: avisar só faz sentido com e-mail no agendamento.
    it('com e-mail e caixa marcada → notifyPatient true; desmarcada → false; e-mail nunca no payload', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
        contactEmail: 'maria@x.com',
      });
      const events = capture();
      // Quando
      await rescheduling.reschedule(professionalId, a.id, {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 30,
        notifyPatient: true,
      });
      await rescheduling.reschedule(professionalId, a.id, {
        startAt: iso('2026-11-09 16:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      // Então
      const emitted = rescheduledEvents(events);
      expect(emitted).toHaveLength(2);
      expect(emitted[0].payload).toMatchObject({ notifyPatient: true });
      expect(emitted[1].payload).toMatchObject({ notifyPatient: false });
      expect(JSON.stringify(emitted)).not.toContain('maria@x.com');
    });

    // Foco da revisão, item 4 (Decisão 1): mesmos valores → 200 sem mudança e sem evento.
    it('mesmo início, mesma duração e serviceId omitido → agendamento inalterado, sem AppointmentEvent e sem evento', async () => {
      // Dado
      const service = await makeService(prisma, {
        professionalId,
        name: 'Limpeza',
        durationMinutes: 30,
      });
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 30,
        status: 'CONFIRMED',
        serviceId: service.id,
      });
      const before = await rowOf(a.id);
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando
      const view = await rescheduling.reschedule(professionalId, a.id, {
        startAt: iso('2026-11-09 09:00'),
        durationMinutes: 30,
        notifyPatient: true,
      });
      // Então
      expect(await rowOf(a.id)).toEqual(before);
      expect(auditBefore).toBe(0);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(events.list()).toEqual([]);
      expect(asDto(view)).toMatchObject({
        id: a.id,
        status: 'CONFIRMED',
        startAt: iso('2026-11-09 09:00'),
        endAt: iso('2026-11-09 09:30'),
        serviceId: service.id,
        procedureName: 'Limpeza',
      });
    });

    it('mesmo início, mesma duração e o mesmo serviceId informado → inalterado, sem AppointmentEvent e sem evento', async () => {
      // Dado
      const service = await makeService(prisma, {
        professionalId,
        durationMinutes: 30,
      });
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
        serviceId: service.id,
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      await rescheduling.reschedule(professionalId, a.id, {
        startAt: iso('2026-11-09 09:00'),
        durationMinutes: 30,
        serviceId: service.id,
        notifyPatient: false,
      });
      // Então
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    // A view sai da leitura feita dentro da tx: o procedimento mantido precisa vir nela.
    it('mover agendamento com procedimento ativo e serviceId omitido → mantém o serviceId e devolve o procedureName', async () => {
      // Dado
      const service = await makeService(prisma, {
        professionalId,
        name: 'Limpeza',
        durationMinutes: 30,
      });
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 30,
        status: 'CONFIRMED',
        serviceId: service.id,
      });
      // Quando
      const view = await rescheduling.reschedule(professionalId, a.id, {
        startAt: iso('2026-11-09 15:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      // Então
      const row = await rowOf(a.id);
      expect(row.serviceId).toBe(service.id);
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 15:00'));
      expect(await prisma.appointmentEvent.count()).toBe(1);
      expect(view.procedureName).toBe('Limpeza');
      expect(asDto(view)).toMatchObject({
        id: a.id,
        startAt: iso('2026-11-09 15:00'),
        endAt: iso('2026-11-09 15:30'),
        serviceId: service.id,
        procedureName: 'Limpeza',
      });
    });

    it('mover sobrepondo parcialmente o próprio intervalo (09:00–09:30 → 09:15–09:45) → ok, não conflita consigo mesmo', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      // Quando
      await rescheduling.reschedule(professionalId, a.id, {
        startAt: iso('2026-11-09 09:15'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      // Então
      const row = await rowOf(a.id);
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 09:15'));
      expect(row.endAt).toEqual(clinicInstant('2026-11-09 09:45'));
      expect(await prisma.appointmentEvent.count()).toBe(1);
    });

    it('duração 25 → INVALID_DURATION, agendamento inalterado e sem evento', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const err = await failureOf(
        rescheduling.reschedule(professionalId, a.id, {
          startAt: iso('2026-11-09 15:00'),
          durationMinutes: 25,
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('INVALID_DURATION');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    it('id inexistente → NOT_FOUND', async () => {
      const err = await failureOf(
        rescheduling.reschedule(professionalId, randomUUID(), {
          startAt: iso('2026-11-09 15:00'),
          durationMinutes: 30,
          notifyPatient: false,
        }),
      );
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('NOT_FOUND');
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    it('CANCELLED futuro → INVALID_STATE com currentStatus, inalterado e sem evento', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 11:00'),
        status: 'CANCELLED',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const err = await failureOf(
        rescheduling.reschedule(professionalId, a.id, {
          startAt: iso('2026-11-09 15:00'),
          durationMinutes: 30,
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('INVALID_STATE');
      expect((err as DomainError).details).toEqual({
        currentStatus: 'CANCELLED',
      });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    // Lock de linha FOR UPDATE no agendamento (sem lockSchedule; arquitetura §2.8): as duas
    // remarcações são aplicadas em série, a segunda lendo o estado gravado pela primeira, e
    // a trilha fica encadeada com exatamente um AppointmentEvent por remarcação.
    it('corrida: duas remarcações do mesmo agendamento (15:00 e 16:00) em paralelo → ambas aplicadas, trilha encadeada, um AppointmentEvent por remarcação', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      const events = capture();
      const targets = ['2026-11-09 15:00', '2026-11-09 16:00'];
      // Quando
      const settled = await Promise.allSettled(
        targets.map((t) =>
          rescheduling.reschedule(professionalId, a.id, {
            startAt: iso(t),
            durationMinutes: 30,
            notifyPatient: false,
          }),
        ),
      );
      // Então: com a linha travada, nenhuma perde
      const rejectedReasons: unknown[] = settled.flatMap((s) =>
        s.status === 'rejected' ? [s.reason as unknown] : [],
      );
      expect(rejectedReasons).toEqual([]);
      const applied = settled.filter((s) => s.status === 'fulfilled').length;
      expect(applied).toBe(2);
      const audit = await prisma.appointmentEvent.findMany({
        where: { appointmentId: a.id },
      });
      expect(audit).toHaveLength(2);
      expect(audit.map((e) => e.type)).toEqual(['RESCHEDULED', 'RESCHEDULED']);
      expect(rescheduledEvents(events)).toHaveLength(2);
      // A trilha começa no horário original e o 2º passo parte de onde o 1º chegou.
      const first = audit.find(
        (e) =>
          e.fromStartAt?.getTime() ===
          clinicInstant('2026-11-09 09:00').getTime(),
      );
      expect(first).toBeDefined();
      expect(first!.fromEndAt).toEqual(clinicInstant('2026-11-09 09:30'));
      const second = audit.find((e) => e.id !== first!.id)!;
      expect(second.fromStartAt).toEqual(first!.toStartAt);
      expect(second.fromEndAt).toEqual(first!.toEndAt);
      // Cada passo foi para um dos alvos, e os dois alvos foram usados.
      const targetTimes = targets.map((t) => clinicInstant(t).getTime());
      const byTime = (x: number, y: number) => x - y;
      expect(
        [first!.toStartAt!.getTime(), second.toStartAt!.getTime()].sort(byTime),
      ).toEqual([...targetTimes].sort(byTime));
      // O agendamento termina no destino do último passo da trilha.
      const row = await rowOf(a.id);
      expect(row.startAt).toEqual(second.toStartAt);
      expect(row.endAt).toEqual(second.toEndAt);
      expect(row.status).toBe('CONFIRMED');
    });
  });

  describe('[RN-33] nunca sobrepor', () => {
    // CA-2.7: Dado dois CONFIRMED 09:00–09:30 e 09:30–10:00, quando ela estica o primeiro para
    // 09:00–10:00, então 409 com o segundo; ela move o segundo para 10:00 e repete, e agora
    // funciona.
    it('[CA-2.7] esticar A 09:00–09:30 para 10:00 sobre B 09:30–10:00 → APPOINTMENT_OVERLAP com B; B → 10:00; repetir → 09:00–10:00', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 30,
        status: 'CONFIRMED',
        contactName: 'Ana',
      });
      const b = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:30'),
        durationMinutes: 30,
        status: 'CONFIRMED',
        contactName: 'Bia',
      });
      const aBefore = await rowOf(a.id);
      const events = capture();
      // Quando
      const err = await failureOf(
        rescheduling.reschedule(professionalId, a.id, {
          startAt: iso('2026-11-09 09:00'),
          durationMinutes: 60,
          notifyPatient: false,
        }),
      );
      // Então: 409 só com B (A não conflita consigo mesmo), nada mudou
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('APPOINTMENT_OVERLAP');
      // Comparado como sai no HTTP (JSON): Date e string ISO viram o mesmo texto.
      expect(JSON.parse(JSON.stringify((err as DomainError).details))).toEqual({
        conflicts: [
          {
            id: b.id,
            startAt: iso('2026-11-09 09:30'),
            endAt: iso('2026-11-09 10:00'),
            patientName: 'Bia',
            status: 'CONFIRMED',
          },
        ],
      });
      expect(await rowOf(a.id)).toEqual(aBefore);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);

      // Quando: move B para 10:00 e repete
      await rescheduling.reschedule(professionalId, b.id, {
        startAt: iso('2026-11-09 10:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      await rescheduling.reschedule(professionalId, a.id, {
        startAt: iso('2026-11-09 09:00'),
        durationMinutes: 60,
        notifyPatient: false,
      });
      // Então
      const aRow = await rowOf(a.id);
      expect(aRow.startAt).toEqual(clinicInstant('2026-11-09 09:00'));
      expect(aRow.endAt).toEqual(clinicInstant('2026-11-09 10:00'));
      const bRow = await rowOf(b.id);
      expect(bRow.startAt).toEqual(clinicInstant('2026-11-09 10:00'));
      expect(bRow.endAt).toEqual(clinicInstant('2026-11-09 10:30'));
      expect(await prisma.appointmentEvent.count()).toBe(2);
      expect(rescheduledEvents(events)).toHaveLength(2);
    });
  });

  describe('[RN-34] encaixe na remarcação', () => {
    it('mover para sábado 14/11 10:00 (fora da faixa) → aceito', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        status: 'CONFIRMED',
      });
      // Quando
      await rescheduling.reschedule(professionalId, a.id, {
        startAt: iso('2026-11-14 10:00'),
        durationMinutes: 30,
        notifyPatient: false,
      });
      // Então
      const row = await rowOf(a.id);
      expect(row.startAt).toEqual(clinicInstant('2026-11-14 10:00'));
      expect(row.endAt).toEqual(clinicInstant('2026-11-14 10:30'));
    });
  });

  describe('[RN-35] sem passado', () => {
    // CA-2.8: Dado um agendamento com início no passado, quando ela tenta movê-lo ou criar um
    // novo com início no passado (mesmo 1 minuto atrás), então 422 (RN-35).
    it('[CA-2.8] agora 10:00; CONFIRMED que começou às 09:30 → ALREADY_STARTED, inalterado e sem evento', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 10:00');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:30'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const err = await failureOf(
        rescheduling.reschedule(professionalId, a.id, {
          startAt: iso('2026-11-09 11:00'),
          durationMinutes: 30,
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('ALREADY_STARTED');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    it('[CA-2.8] agora 10:00; CONFIRMED 11:00 movido para 09:59 (1 min atrás) → START_IN_PAST, inalterado e sem evento', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 10:00');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 11:00'),
        status: 'CONFIRMED',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const err = await failureOf(
        rescheduling.reschedule(professionalId, a.id, {
          startAt: iso('2026-11-09 09:59'),
          durationMinutes: 30,
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('START_IN_PAST');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });
  });

  // Foco da revisão, item 6: manter o procedimento desativado é ok; trocar para um
  // desativado ou inexistente não.
  describe('[RN-40] procedimento desativado na remarcação', () => {
    let inactiveId: string;
    let appointmentId: string;

    beforeEach(async () => {
      // Dado: marcado com um procedimento que foi desativado depois
      ({ id: inactiveId } = await makeService(prisma, {
        professionalId,
        name: 'Procedimento Desativado',
        durationMinutes: 60,
        active: false,
      }));
      ({ id: appointmentId } = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:00'),
        durationMinutes: 60,
        status: 'CONFIRMED',
        serviceId: inactiveId,
      }));
    });

    it('serviceId omitido (mantém o desativado) → aceito, continua com o nome', async () => {
      // Quando
      const view = await rescheduling.reschedule(
        professionalId,
        appointmentId,
        {
          startAt: iso('2026-11-09 14:00'),
          durationMinutes: 60,
          notifyPatient: false,
        },
      );
      // Então
      const row = await rowOf(appointmentId);
      expect(row.serviceId).toBe(inactiveId);
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 14:00'));
      expect(row.endAt).toEqual(clinicInstant('2026-11-09 15:00'));
      expect(asDto(view)).toMatchObject({
        serviceId: inactiveId,
        procedureName: 'Procedimento Desativado',
      });
    });

    it('o mesmo serviceId desativado informado → aceito', async () => {
      // Quando
      await rescheduling.reschedule(professionalId, appointmentId, {
        startAt: iso('2026-11-09 14:00'),
        durationMinutes: 60,
        serviceId: inactiveId,
        notifyPatient: false,
      });
      // Então
      const row = await rowOf(appointmentId);
      expect(row.serviceId).toBe(inactiveId);
      expect(row.startAt).toEqual(clinicInstant('2026-11-09 14:00'));
    });

    it('trocar para outro serviceId desativado → PROCEDURE_INACTIVE, inalterado e sem evento', async () => {
      // Dado
      const other = await makeService(prisma, {
        professionalId,
        name: 'Outro Desativado',
        active: false,
      });
      const before = await rowOf(appointmentId);
      const events = capture();
      // Quando
      const err = await failureOf(
        rescheduling.reschedule(professionalId, appointmentId, {
          startAt: iso('2026-11-09 14:00'),
          durationMinutes: 60,
          serviceId: other.id,
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('PROCEDURE_INACTIVE');
      expect(await rowOf(appointmentId)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    it('trocar para serviceId inexistente → PROCEDURE_INACTIVE, inalterado', async () => {
      // Dado
      const before = await rowOf(appointmentId);
      // Quando
      const err = await failureOf(
        rescheduling.reschedule(professionalId, appointmentId, {
          startAt: iso('2026-11-09 14:00'),
          durationMinutes: 60,
          serviceId: randomUUID(),
          notifyPatient: false,
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('PROCEDURE_INACTIVE');
      expect(await rowOf(appointmentId)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    it('trocar para outro procedimento ativo → aceito com o novo serviceId', async () => {
      // Dado
      const active = await makeService(prisma, {
        professionalId,
        name: 'Clareamento Ativo',
        durationMinutes: 60,
      });
      // Quando
      const view = await rescheduling.reschedule(
        professionalId,
        appointmentId,
        {
          startAt: iso('2026-11-09 14:00'),
          durationMinutes: 60,
          serviceId: active.id,
          notifyPatient: false,
        },
      );
      // Então
      expect((await rowOf(appointmentId)).serviceId).toBe(active.id);
      expect(asDto(view)).toMatchObject({
        serviceId: active.id,
        procedureName: 'Clareamento Ativo',
      });
    });

    it('serviceId null → fica sem procedimento', async () => {
      // Quando
      const view = await rescheduling.reschedule(
        professionalId,
        appointmentId,
        {
          startAt: iso('2026-11-09 14:00'),
          durationMinutes: 60,
          serviceId: null,
          notifyPatient: false,
        },
      );
      // Então
      expect((await rowOf(appointmentId)).serviceId).toBeNull();
      expect(asDto(view)).toMatchObject({
        serviceId: null,
        procedureName: null,
      });
    });
  });
});
