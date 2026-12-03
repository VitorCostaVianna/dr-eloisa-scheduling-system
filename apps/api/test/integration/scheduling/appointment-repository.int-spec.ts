import type { AppointmentStatus } from '@prisma/client';
import {
  isOverlapViolation,
  isUniqueViolation,
} from '../../../src/common/prisma/prisma-errors';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { AppointmentRepository } from '../../../src/scheduling/infra/appointment.repository';
import { PatientRepository } from '../../../src/scheduling/infra/patient.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant } from '../../support/clock';
import { truncateAll } from '../../support/db';
import {
  makeAppointment,
  makePatient,
  seedProfessional,
} from '../../support/factories';

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

describe('[RN-33] repositório de agendamento / spec 5 transição condicional', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let repo: AppointmentRepository;
  let patients: PatientRepository;
  let professionalId: string;

  const now = clinicInstant('2026-11-01 12:00');
  const future = clinicInstant('2026-11-02 10:00');
  const past = clinicInstant('2026-10-30 10:00');

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.prisma;
    repo = ctx.app.get(AppointmentRepository);
    patients = ctx.app.get(PatientRepository);
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    ({ professionalId } = await seedProfessional(prisma));
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await ctx.app.close();
  });

  describe('transition', () => {
    it('status certo → ok:true, linha alterada e exatamente um AppointmentEvent correto', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        status: 'CONFIRMED',
      });
      // Quando
      const result = await prisma.$transaction((tx) =>
        repo.transition(tx, {
          professionalId,
          id,
          from: ['CONFIRMED'],
          data: {
            status: 'CANCELLED',
            cancelledBy: 'DENTIST',
            closedAt: now,
          },
          event: { type: 'CANCELLED', actor: 'DENTIST', toStatus: 'CANCELLED' },
        }),
      );
      // Então
      const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
      const events = await prisma.appointmentEvent.findMany();
      expect(result.ok).toBe(true);
      expect(row.status).toBe('CANCELLED');
      expect(row.cancelledBy).toBe('DENTIST');
      expect(row.closedAt).toEqual(now);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        appointmentId: id,
        type: 'CANCELLED',
        actor: 'DENTIST',
        fromStatus: 'CONFIRMED',
        toStatus: 'CANCELLED',
      });
      if (result.ok) expect(result.auditEventId).toBe(events[0].id);
    });

    it('grava fromStartAt/fromEndAt/toStartAt/toEndAt informados no evento', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        status: 'CONFIRMED',
      });
      const oldEnd = clinicInstant('2026-11-02 10:30');
      const newStart = clinicInstant('2026-11-03 14:00');
      const newEnd = clinicInstant('2026-11-03 14:30');
      // Quando
      await prisma.$transaction((tx) =>
        repo.transition(tx, {
          professionalId,
          id,
          from: ['CONFIRMED'],
          data: { startAt: newStart, endAt: newEnd },
          event: {
            type: 'RESCHEDULED',
            actor: 'DENTIST',
            toStatus: 'CONFIRMED',
            fromStartAt: future,
            fromEndAt: oldEnd,
            toStartAt: newStart,
            toEndAt: newEnd,
          },
        }),
      );
      // Então
      const event = await prisma.appointmentEvent.findFirstOrThrow();
      expect(event.fromStartAt).toEqual(future);
      expect(event.fromEndAt).toEqual(oldEnd);
      expect(event.toStartAt).toEqual(newStart);
      expect(event.toEndAt).toEqual(newEnd);
    });

    it('status errado → ok:false com current.status atual, zero eventos e linha intacta', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        status: 'CANCELLED',
      });
      // Quando
      const result = await prisma.$transaction((tx) =>
        repo.transition(tx, {
          professionalId,
          id,
          from: ['CONFIRMED'],
          data: { status: 'COMPLETED' },
          event: { type: 'COMPLETED', actor: 'DENTIST', toStatus: 'COMPLETED' },
        }),
      );
      // Então
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.current?.status).toBe('CANCELLED');
      expect(await prisma.appointmentEvent.count()).toBe(0);
      const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe('CANCELLED');
    });

    it('id inexistente → ok:false com current null e zero eventos', async () => {
      // Quando
      const result = await prisma.$transaction((tx) =>
        repo.transition(tx, {
          professionalId,
          id: UNKNOWN_ID,
          from: ['CONFIRMED'],
          data: { status: 'CANCELLED' },
          event: { type: 'CANCELLED', actor: 'DENTIST', toStatus: 'CANCELLED' },
        }),
      );
      // Então
      expect(result).toEqual({ ok: false, current: null });
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    it('outro professionalId não casa → ok:false e linha intacta', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        status: 'CONFIRMED',
      });
      // Quando
      const result = await prisma.$transaction((tx) =>
        repo.transition(tx, {
          professionalId: UNKNOWN_ID,
          id,
          from: ['CONFIRMED'],
          data: { status: 'CANCELLED' },
          event: { type: 'CANCELLED', actor: 'DENTIST', toStatus: 'CANCELLED' },
        }),
      );
      // Então
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.current).toBeNull();
      expect(await prisma.appointmentEvent.count()).toBe(0);
      const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe('CONFIRMED');
    });

    it('guarda startAt:{gt:now} falhando (consulta já começou) → ok:false, zero eventos, linha intacta', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: past,
        status: 'CONFIRMED',
      });
      // Quando
      const result = await prisma.$transaction((tx) =>
        repo.transition(tx, {
          professionalId,
          id,
          from: ['CONFIRMED'],
          startAt: { gt: now },
          data: { status: 'CANCELLED' },
          event: { type: 'CANCELLED', actor: 'DENTIST', toStatus: 'CANCELLED' },
        }),
      );
      // Então
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.current?.status).toBe('CONFIRMED');
      expect(await prisma.appointmentEvent.count()).toBe(0);
      const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe('CONFIRMED');
    });

    it('guarda startAt:{gt:now} com início no futuro → ok:true', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        status: 'CONFIRMED',
      });
      // Quando
      const result = await prisma.$transaction((tx) =>
        repo.transition(tx, {
          professionalId,
          id,
          from: ['CONFIRMED'],
          startAt: { gt: now },
          data: { status: 'CANCELLED' },
          event: { type: 'CANCELLED', actor: 'DENTIST', toStatus: 'CANCELLED' },
        }),
      );
      // Então
      expect(result.ok).toBe(true);
      expect(await prisma.appointmentEvent.count()).toBe(1);
    });

    it('guarda startAt:{lte:now} falhando (consulta no futuro) → ok:false, zero eventos, linha intacta', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        status: 'CONFIRMED',
      });
      // Quando
      const result = await prisma.$transaction((tx) =>
        repo.transition(tx, {
          professionalId,
          id,
          from: ['CONFIRMED'],
          startAt: { lte: now },
          data: { status: 'COMPLETED' },
          event: { type: 'COMPLETED', actor: 'DENTIST', toStatus: 'COMPLETED' },
        }),
      );
      // Então
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.current?.status).toBe('CONFIRMED');
      expect(await prisma.appointmentEvent.count()).toBe(0);
      const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe('CONFIRMED');
    });

    it('guarda startAt:{lte:now} com início exatamente em now → ok:true (limite inclusivo)', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: now,
        status: 'CONFIRMED',
      });
      // Quando
      const result = await prisma.$transaction((tx) =>
        repo.transition(tx, {
          professionalId,
          id,
          from: ['CONFIRMED'],
          startAt: { lte: now },
          data: { status: 'COMPLETED' },
          event: { type: 'COMPLETED', actor: 'DENTIST', toStatus: 'COMPLETED' },
        }),
      );
      // Então
      expect(result.ok).toBe(true);
      expect(await prisma.appointmentEvent.count()).toBe(1);
    });

    it.each<AppointmentStatus>(['PENDING', 'CONFIRMED'])(
      'from com dois status, linha %s → fromStatus do evento é o status real',
      async (actual) => {
        // Dado
        const { id } = await makeAppointment(prisma, {
          professionalId,
          startAt: future,
          status: actual,
        });
        // Quando
        const result = await prisma.$transaction((tx) =>
          repo.transition(tx, {
            professionalId,
            id,
            from: ['PENDING', 'CONFIRMED'],
            data: { status: 'CANCELLED' },
            event: {
              type: 'CANCELLED',
              actor: 'DENTIST',
              toStatus: 'CANCELLED',
            },
          }),
        );
        // Então
        expect(result.ok).toBe(true);
        const events = await prisma.appointmentEvent.findMany();
        expect(events).toHaveLength(1);
        expect(events[0].fromStatus).toBe(actual);
        expect(events[0].toStatus).toBe('CANCELLED');
      },
    );

    it('atomicidade: transition ok e depois throw na mesma $transaction → rollback (linha intacta, zero eventos)', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        status: 'CONFIRMED',
      });
      // Quando
      const attempt = prisma.$transaction(async (tx) => {
        const result = await repo.transition(tx, {
          professionalId,
          id,
          from: ['CONFIRMED'],
          data: { status: 'CANCELLED' },
          event: { type: 'CANCELLED', actor: 'DENTIST', toStatus: 'CANCELLED' },
        });
        expect(result.ok).toBe(true);
        throw new Error('falha depois da transição');
      });
      // Então
      await expect(attempt).rejects.toThrow('falha depois da transição');
      const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe('CONFIRMED');
      expect(row.cancelledBy).toBeNull();
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    it('corrida: duas CONFIRMED→CANCELLED no mesmo id, cada uma na sua tx → uma ok, uma não, um único evento', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        status: 'CONFIRMED',
      });
      const cancel = () =>
        prisma.$transaction((tx) =>
          repo.transition(tx, {
            professionalId,
            id,
            from: ['CONFIRMED'],
            data: { status: 'CANCELLED' },
            event: {
              type: 'CANCELLED',
              actor: 'DENTIST',
              toStatus: 'CANCELLED',
            },
          }),
        );
      // Quando
      const settled = await Promise.allSettled([cancel(), cancel()]);
      // Então
      expect(settled.every((s) => s.status === 'fulfilled')).toBe(true);
      const results = settled.map((s) =>
        s.status === 'fulfilled' ? s.value : null,
      );
      expect(results.filter((r) => r?.ok === true)).toHaveLength(1);
      expect(results.filter((r) => r?.ok === false)).toHaveLength(1);
      const loser = results.find((r) => r?.ok === false);
      if (loser && !loser.ok) expect(loser.current?.status).toBe('CANCELLED');
      expect(await prisma.appointmentEvent.count()).toBe(1);
    });
  });

  describe('recordEvent', () => {
    it('grava uma linha só com as colunas do schema (sem PII) e devolve o id', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        status: 'PENDING',
        contactName: 'Maria Silva',
        contactEmail: 'maria@example.com',
        notes: 'observação privada',
        cancellationToken: 'token-secreto',
      });
      // Quando
      const created = await prisma.$transaction((tx) =>
        repo.recordEvent(tx, {
          appointmentId: id,
          type: 'REQUESTED',
          actor: 'PATIENT',
          fromStatus: null,
          toStatus: 'PENDING',
        }),
      );
      // Então
      const rows = await prisma.appointmentEvent.findMany();
      expect(rows).toHaveLength(1);
      expect(created.id).toBe(rows[0].id);
      expect(Object.keys(rows[0]).sort()).toEqual(
        [
          'id',
          'appointmentId',
          'type',
          'actor',
          'fromStatus',
          'toStatus',
          'fromStartAt',
          'fromEndAt',
          'toStartAt',
          'toEndAt',
          'createdAt',
          'seq',
        ].sort(),
      );
      expect(rows[0]).toMatchObject({
        appointmentId: id,
        type: 'REQUESTED',
        actor: 'PATIENT',
        fromStatus: null,
        toStatus: 'PENDING',
      });
      // seq é BigInt: JSON.stringify precisa do conversor.
      const serialized = JSON.stringify(rows[0], (_, v: unknown) =>
        typeof v === 'bigint' ? v.toString() : v,
      );
      for (const pii of [
        'Maria Silva',
        'maria@example.com',
        'observação privada',
        'token-secreto',
      ]) {
        expect(serialized).not.toContain(pii);
      }
    });
  });

  describe('insertConfirmedDirect', () => {
    const input = (patientId: string) => ({
      professionalId,
      patientId,
      serviceId: null,
      startAt: clinicInstant('2026-11-02 10:00'),
      endAt: clinicInstant('2026-11-02 10:30'),
      contactName: 'Paciente Direto',
      contactEmail: null,
      notes: null,
      cancellationToken: null,
      idempotencyKey: 'chave-1',
      now,
    });

    it('sucesso → CONFIRMED, source DENTIST, confirmedAt = now e nenhum evento gravado', async () => {
      // Dado
      const patient = await makePatient(prisma);
      // Quando
      const created = await prisma.$transaction((tx) =>
        repo.insertConfirmedDirect(tx, {
          ...input(patient.id),
          notes: 'obs',
          contactEmail: 'a@b.com',
        }),
      );
      // Então
      const row = await prisma.appointment.findUniqueOrThrow({
        where: { id: created.id },
      });
      expect(row).toMatchObject({
        professionalId,
        patientId: patient.id,
        status: 'CONFIRMED',
        source: 'DENTIST',
        contactName: 'Paciente Direto',
        contactEmail: 'a@b.com',
        notes: 'obs',
        idempotencyKey: 'chave-1',
      });
      expect(row.confirmedAt).toEqual(now);
      expect(row.startAt).toEqual(clinicInstant('2026-11-02 10:00'));
      expect(row.endAt).toEqual(clinicInstant('2026-11-02 10:30'));
      expect(created).toMatchObject({
        id: row.id,
        status: 'CONFIRMED',
        source: 'DENTIST',
        confirmedAt: now,
      });
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    it('sobre um ocupante → o erro satisfaz isOverlapViolation e nada é gravado', async () => {
      // Dado
      await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-02 10:15'),
        status: 'PENDING',
      });
      const patient = await makePatient(prisma);
      // Quando
      const err = await prisma
        .$transaction((tx) => repo.insertConfirmedDirect(tx, input(patient.id)))
        .then(
          () => null,
          (e: unknown) => e,
        );
      // Então
      expect(err).not.toBeNull();
      expect(isOverlapViolation(err)).toBe(true);
      expect(await prisma.appointment.count()).toBe(1);
    });

    it('idempotencyKey repetida → isUniqueViolation(err, "idempotencyKey")', async () => {
      // Dado
      await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-02 15:00'),
        idempotencyKey: 'chave-1',
      });
      const patient = await makePatient(prisma);
      // Quando
      const err = await prisma
        .$transaction((tx) => repo.insertConfirmedDirect(tx, input(patient.id)))
        .then(
          () => null,
          (e: unknown) => e,
        );
      // Então
      expect(err).not.toBeNull();
      expect(isUniqueViolation(err, 'idempotencyKey')).toBe(true);
      expect(isOverlapViolation(err)).toBe(false);
    });
  });

  describe('findOccupyingIn', () => {
    const from = clinicInstant('2026-11-02 10:00');
    const to = clinicInstant('2026-11-02 11:00');

    it.each<AppointmentStatus>(['CANCELLED', 'REJECTED', 'EXPIRED'])(
      'ignora agendamento %s',
      async (status) => {
        // Dado
        await makeAppointment(prisma, {
          professionalId,
          startAt: clinicInstant('2026-11-02 10:15'),
          status,
        });
        // Quando
        const found = await repo.findOccupyingIn(
          prisma,
          professionalId,
          from,
          to,
        );
        // Então
        expect(found).toEqual([]);
      },
    );

    it.each<AppointmentStatus>(['PENDING', 'CONFIRMED'])(
      'devolve agendamento %s dentro da janela com os campos de ConflictRecord',
      async (status) => {
        // Dado
        const { id } = await makeAppointment(prisma, {
          professionalId,
          startAt: clinicInstant('2026-11-02 10:15'),
          status,
          contactName: 'Fulana',
        });
        // Quando
        const found = await repo.findOccupyingIn(
          prisma,
          professionalId,
          from,
          to,
        );
        // Então
        expect(found).toEqual([
          {
            id,
            startAt: clinicInstant('2026-11-02 10:15'),
            endAt: clinicInstant('2026-11-02 10:45'),
            contactName: 'Fulana',
            status,
          },
        ]);
      },
    );

    it('respeita [início, fim): quem termina em `from` ou começa em `to` fica fora', async () => {
      // Dado
      await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-02 09:30'), // termina 10:00 = from
      });
      await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-02 11:00'), // começa 11:00 = to
      });
      const { id: inside } = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-02 10:30'),
      });
      // Quando
      const found = await repo.findOccupyingIn(
        prisma,
        professionalId,
        from,
        to,
      );
      // Então
      expect(found.map((f) => f.id)).toEqual([inside]);
    });

    it('inclui quem cruza a borda da janela', async () => {
      // Dado
      const { id: crossesStart } = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-02 09:45'), // 09:45-10:15
      });
      const { id: crossesEnd } = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-02 10:45'), // 10:45-11:15
      });
      // Quando
      const found = await repo.findOccupyingIn(
        prisma,
        professionalId,
        from,
        to,
      );
      // Então
      expect(found.map((f) => f.id).sort()).toEqual(
        [crossesStart, crossesEnd].sort(),
      );
    });

    it('respeita excludeId', async () => {
      // Dado
      const { id: mine } = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-02 10:00'),
      });
      const { id: other } = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-02 10:30'),
      });
      // Quando
      const found = await repo.findOccupyingIn(
        prisma,
        professionalId,
        from,
        to,
        mine,
      );
      // Então
      expect(found.map((f) => f.id)).toEqual([other]);
    });

    it('funciona dentro de uma transação (tx como Db)', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-02 10:00'),
      });
      // Quando
      const found = await prisma.$transaction((tx) =>
        repo.findOccupyingIn(tx, professionalId, from, to),
      );
      // Então
      expect(found.map((f) => f.id)).toEqual([id]);
    });
  });

  describe('findById / findByIdempotencyKey', () => {
    it('findById devolve o registro completo; outro professionalId ou id inexistente → null', async () => {
      // Dado
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        contactName: 'Beltrana',
        contactEmail: 'b@example.com',
        notes: 'n',
        cancellationToken: 'tok',
        idempotencyKey: 'k-1',
      });
      // Quando
      const found = await repo.findById(prisma, professionalId, id);
      // Então
      expect(found).toMatchObject({
        id,
        professionalId,
        status: 'CONFIRMED',
        source: 'DENTIST',
        startAt: future,
        contactName: 'Beltrana',
        contactEmail: 'b@example.com',
        notes: 'n',
        cancellationToken: 'tok',
        idempotencyKey: 'k-1',
        serviceId: null,
        cancelledBy: null,
        cancelReason: null,
        closedAt: null,
        confirmedAt: null,
      });
      expect(await repo.findById(prisma, UNKNOWN_ID, id)).toBeNull();
      expect(
        await repo.findById(prisma, professionalId, UNKNOWN_ID),
      ).toBeNull();
    });

    it('findByIdempotencyKey inclui patientPhone; outro professionalId ou chave desconhecida → null', async () => {
      // Dado
      const patient = await makePatient(prisma, { phone: '+5531988887777' });
      const { id } = await makeAppointment(prisma, {
        professionalId,
        startAt: future,
        patientId: patient.id,
        idempotencyKey: 'k-2',
      });
      // Quando
      const found = await repo.findByIdempotencyKey(
        prisma,
        professionalId,
        'k-2',
      );
      // Então
      expect(found?.id).toBe(id);
      expect(found?.patientPhone).toBe('+5531988887777');
      expect(
        await repo.findByIdempotencyKey(prisma, UNKNOWN_ID, 'k-2'),
      ).toBeNull();
      expect(
        await repo.findByIdempotencyKey(
          prisma,
          professionalId,
          'k-desconhecida',
        ),
      ).toBeNull();
    });
  });

  describe('PatientRepository', () => {
    it('findByPhone: existe → registro; não existe → null; telefone distinto → null', async () => {
      // Dado
      const created = await prisma.patient.create({
        data: {
          name: 'Ciclana',
          phone: '+5531977776666',
          email: 'c@example.com',
        },
      });
      // Quando / Então
      expect(await patients.findByPhone(prisma, '+5531977776666')).toEqual({
        id: created.id,
        name: 'Ciclana',
        phone: '+5531977776666',
        email: 'c@example.com',
      });
      expect(await patients.findByPhone(prisma, '+5531977776667')).toBeNull();
      expect(await patients.findByPhone(prisma, '+5511977776666')).toBeNull();
    });

    it('create grava e devolve PatientRecord (e-mail opcional)', async () => {
      // Quando
      const withEmail = await prisma.$transaction((tx) =>
        patients.create(tx, {
          name: 'Com Email',
          phone: '+5531911112222',
          email: 'x@example.com',
        }),
      );
      const withoutEmail = await prisma.$transaction((tx) =>
        patients.create(tx, {
          name: 'Sem Email',
          phone: '+5531933334444',
          email: null,
        }),
      );
      // Então
      expect(withEmail).toEqual({
        id: expect.any(String),
        name: 'Com Email',
        phone: '+5531911112222',
        email: 'x@example.com',
      });
      expect(withoutEmail.email).toBeNull();
      expect(await prisma.patient.count()).toBe(2);
      const row = await prisma.patient.findUniqueOrThrow({
        where: { id: withEmail.id },
      });
      expect(row.phone).toBe('+5531911112222');
    });

    it('create com telefone repetido → violação de unicidade em phone', async () => {
      // Dado
      await prisma.patient.create({
        data: { name: 'Existente', phone: '+5531955554444' },
      });
      // Quando
      const err = await prisma
        .$transaction((tx) =>
          patients.create(tx, {
            name: 'Duplicada',
            phone: '+5531955554444',
            email: null,
          }),
        )
        .then(
          () => null,
          (e: unknown) => e,
        );
      // Então
      expect(isUniqueViolation(err, 'phone')).toBe(true);
    });
  });
});
