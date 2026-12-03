import { randomUUID } from 'node:crypto';
import type { CreateBlockRequest } from '@sistema-agendamento/shared-types';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { AvailabilityService } from '../../../src/scheduling/application/availability.service';
import { RescheduleAppointmentService } from '../../../src/scheduling/application/reschedule-appointment.service';
import { ScheduleConfigService } from '../../../src/scheduling/application/schedule-config.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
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

// RN-43/RN-44 (T7) contra o Postgres de teste; "agora" = segunda 09/11 08:00, salvo onde o
// teste diz outra coisa. Cenário da spec: A 13:30, B 14:30, C 15:30 na terça 10/11 (30 min),
// bloqueio PERIOD terça 13:30–16:30.
describe('Bloqueio sobre agendamentos (RN-43, RN-44) — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let config: ScheduleConfigService;
  let availability: AvailabilityService;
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

  const rowOf = (id: string) =>
    prisma.appointment.findUniqueOrThrow({ where: { id } });

  const cancelledEvents = (events: ReturnType<typeof captureEvents>) =>
    events.list().filter((e) => e.name === AppointmentEvents.Cancelled);

  const TUESDAY_BLOCK: CreateBlockRequest = {
    kind: 'PERIOD',
    startAt: iso('2026-11-10 13:30'),
    endAt: iso('2026-11-10 16:30'),
    reason: 'Curso',
  };

  /** A, B e C da spec, CONFIRMED de 30 min; A com e-mail (aviso), B e C sem. */
  const makeABC = async () => {
    const a = await makeAppointment(prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-10 13:30'),
      status: 'CONFIRMED',
      contactName: 'Ana',
      contactEmail: 'ana@x.com',
    });
    const b = await makeAppointment(prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-10 14:30'),
      status: 'CONFIRMED',
      contactName: 'Bia',
    });
    const c = await makeAppointment(prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-10 15:30'),
      status: 'CONFIRMED',
      contactName: 'Cida',
    });
    return { a, b, c };
  };

  /** O AffectedAppointmentDto esperado de um agendamento de 30 min sem procedimento. */
  const affectedDto = (
    id: string,
    start: string,
    end: string,
    patientName: string,
    hasEmail: boolean,
  ) => ({
    id,
    startAt: iso(start),
    endAt: iso(end),
    patientName,
    procedureName: null,
    status: 'CONFIRMED',
    hasEmail,
  });

  /**
   * Espera até um UPDATE em "Appointment" aparecer esperando lock em pg_stat_activity. Polling
   * de 10 ms com teto de 500 tentativas: a condição é o estado do Postgres, não o tempo.
   */
  const waitForUpdateBlockedOnLock = async () => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND query ILIKE '%UPDATE%"Appointment"%'`;
      if (n === 1) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('createBlock não chegou a esperar o lock de B');
  };

  /** n CONFIRMED de 30 min em sequência a partir de ter 10/11 00:00, um paciente só. */
  const makeRun = async (n: number): Promise<string[]> => {
    const patient = await makePatient(prisma);
    const first = clinicInstant('2026-11-10 00:00');
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const { id } = await makeAppointment(prisma, {
        professionalId,
        patientId: patient.id,
        startAt: new Date(first.getTime() + i * 30 * 60_000),
        status: 'CONFIRMED',
      });
      ids.push(id);
    }
    return ids;
  };

  /** Ter 10/11 a sáb 14/11 inteiros: cabem 240 agendamentos de 30 min. */
  const WEEK_BLOCK: CreateBlockRequest = {
    kind: 'FULL_DAYS',
    fromDate: '2026-11-10',
    toDate: '2026-11-14',
  };

  // Captura restaurada no afterEach: não vaza para o próximo teste se uma asserção falhar.
  let captured: ReturnType<typeof captureEvents> | null = null;
  const capture = () => (captured = captureEvents(ctx.app));

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    config = ctx.app.get(ScheduleConfigService);
    availability = ctx.app.get(AvailabilityService);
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

  describe('[RN-43] bloqueio sobre agendamentos', () => {
    // CA-2.11: Dado três CONFIRMED futuros na terça 10/11 à tarde (A, B, C), quando ela cria
    // um bloqueio 13:30–16:30 na terça, então a prévia lista A, B e C com todos marcados para
    // cancelar. Ao confirmar sem mudar nada, os três ficam CANCELLED, cancelReason = BLOCK, e
    // o bloqueio existe. [...] Se ela fechar a prévia sem confirmar, nada muda.
    it('[CA-2.11] prévia do bloqueio ter 13:30–16:30 lista A, B, C por horário e não escreve nada', async () => {
      // Dado
      const { a, b, c } = await makeABC();
      const rowsBefore = await Promise.all([a, b, c].map((x) => rowOf(x.id)));
      const blocksBefore = await prisma.scheduleBlock.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando
      const preview = await config.previewBlock(professionalId, TUESDAY_BLOCK);
      // Então: a lista, por horário
      expect(preview).toEqual({
        startAt: iso('2026-11-10 13:30'),
        endAt: iso('2026-11-10 16:30'),
        affected: [
          affectedDto(
            a.id,
            '2026-11-10 13:30',
            '2026-11-10 14:00',
            'Ana',
            true,
          ),
          affectedDto(
            b.id,
            '2026-11-10 14:30',
            '2026-11-10 15:00',
            'Bia',
            false,
          ),
          affectedDto(
            c.id,
            '2026-11-10 15:30',
            '2026-11-10 16:00',
            'Cida',
            false,
          ),
        ],
      });
      // Então: fechar a prévia sem confirmar → nada muda
      expect(blocksBefore).toBe(0);
      expect(await prisma.scheduleBlock.count()).toBe(blocksBefore);
      expect(auditBefore).toBe(0);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(await Promise.all([a, b, c].map((x) => rowOf(x.id)))).toEqual(
        rowsBefore,
      );
      expect(events.list()).toEqual([]);
    });

    it('[CA-2.11] confirmar sem mudar nada (affectedIds [A,B,C], keepIds []) → os três CANCELLED por BLOCK, 3 AppointmentEvent, 3 appointment.cancelled e o bloqueio existe', async () => {
      // Dado
      const { a, b, c } = await makeABC();
      const before = await Promise.all([a, b, c].map((x) => rowOf(x.id)));
      const events = capture();
      // Quando
      const block = await config.createBlock(professionalId, {
        ...TUESDAY_BLOCK,
        affectedIds: [a.id, b.id, c.id],
        keepIds: [],
      });
      // Então: o bloqueio existe
      const blocks = await prisma.scheduleBlock.findMany();
      expect(blocks).toHaveLength(1);
      expect(blocks[0].id).toBe(block.id);
      expect(blocks[0].startAt).toEqual(clinicInstant('2026-11-10 13:30'));
      expect(blocks[0].endAt).toEqual(clinicInstant('2026-11-10 16:30'));
      // Então: os três CANCELLED pela dentista por BLOCK, closedAt = cancelledAt = agora
      for (const prev of before) {
        const row = await rowOf(prev.id);
        expect(row).toEqual({
          ...prev,
          status: 'CANCELLED',
          cancelledBy: 'DENTIST',
          cancelReason: 'BLOCK',
          cancelledAt: now,
          closedAt: now,
          updatedAt: row.updatedAt,
        });
      }
      // Então: um AppointmentEvent CANCELLED por agendamento
      const audit = await prisma.appointmentEvent.findMany();
      expect(audit).toHaveLength(3);
      expect(audit.map((e) => e.appointmentId).sort()).toEqual(
        [a.id, b.id, c.id].sort(),
      );
      for (const e of audit) {
        expect(e).toMatchObject({
          type: 'CANCELLED',
          actor: 'DENTIST',
          fromStatus: 'CONFIRMED',
          toStatus: 'CANCELLED',
        });
      }
      // Então: um appointment.cancelled por agendamento, reason BLOCK; aviso só com e-mail
      const auditIdOf = (id: string) =>
        audit.find((e) => e.appointmentId === id)!.id;
      const emitted = cancelledEvents(events)
        .map((e) => e.payload as { appointmentId: string })
        .sort((x, y) => x.appointmentId.localeCompare(y.appointmentId));
      const expected = [
        [a.id, true],
        [b.id, false],
        [c.id, false],
      ]
        .map(([id, notifyPatient]) => ({
          appointmentId: id as string,
          auditEventId: auditIdOf(id as string),
          occurredAt: now.toISOString(),
          actor: 'DENTIST',
          reason: 'BLOCK',
          previousStatus: 'CONFIRMED',
          notifyPatient,
        }))
        .sort((x, y) => x.appointmentId.localeCompare(y.appointmentId));
      expect(emitted).toEqual(expected);
      // Sem dado pessoal nem o motivo do bloqueio nos eventos.
      const serialized = JSON.stringify(events.list());
      for (const secret of ['Ana', 'ana@x.com', 'Curso']) {
        expect(serialized).not.toContain(secret);
      }
    });

    // CA-2.11 (2ª parte): Repetindo o cenário mas marcando B para manter, então A e C são
    // cancelados, B continua CONFIRMED dentro do bloqueio, e a disponibilidade pública da
    // tarde continua vazia.
    it('[CA-2.11] keepIds [B] → A e C CANCELLED, B CONFIRMED intacto e o motor não oferece nenhum início entre 13:30 e 16:30 na terça', async () => {
      // Dado
      const service = await makeService(prisma, {
        professionalId,
        name: 'Limpeza',
        durationMinutes: 30,
      });
      const { a, b, c } = await makeABC();
      const bBefore = await rowOf(b.id);
      const events = capture();
      // Quando
      await config.createBlock(professionalId, {
        ...TUESDAY_BLOCK,
        affectedIds: [a.id, b.id, c.id],
        keepIds: [b.id],
      });
      // Então
      expect((await rowOf(a.id)).status).toBe('CANCELLED');
      expect((await rowOf(a.id)).cancelReason).toBe('BLOCK');
      expect((await rowOf(c.id)).status).toBe('CANCELLED');
      expect((await rowOf(c.id)).cancelReason).toBe('BLOCK');
      expect(await rowOf(b.id)).toEqual(bBefore);
      expect(await prisma.scheduleBlock.count()).toBe(1);
      const audit = await prisma.appointmentEvent.findMany();
      expect(audit.map((e) => e.appointmentId).sort()).toEqual(
        [a.id, c.id].sort(),
      );
      expect(
        cancelledEvents(events)
          .map((e) => (e.payload as { appointmentId: string }).appointmentId)
          .sort(),
      ).toEqual([a.id, c.id].sort());
      // Então: terça só com a manhã (RN-01: 08:00–11:00; a tarde 13:30–16:30 está bloqueada)
      const res = await availability.getPublicAvailability({
        from: '2026-11-10',
        to: '2026-11-10',
        serviceId: service.id,
      });
      const starts = res.days.find((d) => d.date === '2026-11-10')?.starts;
      expect(starts).toEqual(
        ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30'].map((t) =>
          iso(`2026-11-10 ${t}`),
        ),
      );
    });

    // CA-2.12: Dado a prévia de um bloqueio com A e B, quando um terceiro agendamento entra
    // no período (ou A é cancelado) antes da confirmação, então a confirmação enviando
    // affectedIds = [A, B] responde 409 com a lista atualizada, e nada é criado nem
    // cancelado. keepIds com id fora de affectedIds → 422.
    it('[CA-2.12] prévia com A e B; C entra no período; confirmar com affectedIds [A,B] → BLOCK_AFFECTED_CHANGED com [A,B,C], nada criado nem cancelado', async () => {
      // Dado: a prévia com A e B
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 13:30'),
        status: 'CONFIRMED',
        contactName: 'Ana',
        contactEmail: 'ana@x.com',
      });
      const b = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 14:30'),
        status: 'CONFIRMED',
        contactName: 'Bia',
      });
      const preview = await config.previewBlock(professionalId, TUESDAY_BLOCK);
      expect(preview.affected.map((x) => x.id)).toEqual([a.id, b.id]);
      // Dado: C entra no período antes da confirmação
      const c = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 15:30'),
        status: 'CONFIRMED',
        contactName: 'Cida',
      });
      const rowsBefore = await Promise.all([a, b, c].map((x) => rowOf(x.id)));
      const blocksBefore = await prisma.scheduleBlock.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando
      const err = await failureOf(
        config.createBlock(professionalId, {
          ...TUESDAY_BLOCK,
          affectedIds: [a.id, b.id],
          keepIds: [],
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('BLOCK_AFFECTED_CHANGED');
      expect((err as DomainError).details).toEqual({
        affected: [
          affectedDto(
            a.id,
            '2026-11-10 13:30',
            '2026-11-10 14:00',
            'Ana',
            true,
          ),
          affectedDto(
            b.id,
            '2026-11-10 14:30',
            '2026-11-10 15:00',
            'Bia',
            false,
          ),
          affectedDto(
            c.id,
            '2026-11-10 15:30',
            '2026-11-10 16:00',
            'Cida',
            false,
          ),
        ],
      });
      // Nunca telefone, e-mail, observação nem o motivo no details (CLAUDE.md §4.1).
      expect(JSON.stringify((err as DomainError).details)).not.toContain(
        'ana@x.com',
      );
      expect(JSON.stringify((err as DomainError).details)).not.toContain(
        'Curso',
      );
      expect(blocksBefore).toBe(0);
      expect(await prisma.scheduleBlock.count()).toBe(blocksBefore);
      expect(auditBefore).toBe(0);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(await Promise.all([a, b, c].map((x) => rowOf(x.id)))).toEqual(
        rowsBefore,
      );
      expect(events.list()).toEqual([]);
    });

    it('[CA-2.12] prévia com A e B; A é cancelado antes; confirmar com affectedIds [A,B] → BLOCK_AFFECTED_CHANGED com [B], nada criado nem cancelado', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 13:30'),
        status: 'CONFIRMED',
        contactName: 'Ana',
      });
      const b = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 14:30'),
        status: 'CONFIRMED',
        contactName: 'Bia',
      });
      const preview = await config.previewBlock(professionalId, TUESDAY_BLOCK);
      expect(preview.affected.map((x) => x.id)).toEqual([a.id, b.id]);
      // A é cancelado antes da confirmação (outro caminho, fora deste caso de uso).
      await prisma.appointment.update({
        where: { id: a.id },
        data: {
          status: 'CANCELLED',
          cancelledBy: 'DENTIST',
          cancelReason: 'DENTIST',
          cancelledAt: now,
          closedAt: now,
        },
      });
      const rowsBefore = await Promise.all([a, b].map((x) => rowOf(x.id)));
      const blocksBefore = await prisma.scheduleBlock.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando
      const err = await failureOf(
        config.createBlock(professionalId, {
          ...TUESDAY_BLOCK,
          affectedIds: [a.id, b.id],
          keepIds: [],
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('BLOCK_AFFECTED_CHANGED');
      expect((err as DomainError).details).toEqual({
        affected: [
          affectedDto(
            b.id,
            '2026-11-10 14:30',
            '2026-11-10 15:00',
            'Bia',
            false,
          ),
        ],
      });
      expect(await prisma.scheduleBlock.count()).toBe(blocksBefore);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(await Promise.all([a, b].map((x) => rowOf(x.id)))).toEqual(
        rowsBefore,
      );
      expect(events.list()).toEqual([]);
    });

    it('[CA-2.12] keepIds [X] com X fora de affectedIds → INVALID_KEEP_IDS, nada criado nem cancelado', async () => {
      // Dado
      const { a, b, c } = await makeABC();
      const rowsBefore = await Promise.all([a, b, c].map((x) => rowOf(x.id)));
      const blocksBefore = await prisma.scheduleBlock.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando
      const err = await failureOf(
        config.createBlock(professionalId, {
          ...TUESDAY_BLOCK,
          affectedIds: [a.id, b.id, c.id],
          keepIds: [randomUUID()],
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('INVALID_KEEP_IDS');
      expect(blocksBefore).toBe(0);
      expect(await prisma.scheduleBlock.count()).toBe(blocksBefore);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(await Promise.all([a, b, c].map((x) => rowOf(x.id)))).toEqual(
        rowsBefore,
      );
      expect(events.list()).toEqual([]);
    });

    // CA-2.17: Dado "agora" = terça 10/11 14:10 e um CONFIRMED 14:00–15:00 (em andamento) e
    // outro 15:00–15:30, quando ela cria um bloqueio 13:30–16:30 na terça, então a prévia
    // lista só o de 15:00; o de 14:00 não aparece e continua CONFIRMED depois da confirmação.
    it('[CA-2.17] agora ter 14:10; CONFIRMED 14:00–15:00 (em andamento) e 15:00–15:30 → prévia só com o de 15:00; confirmar mantém o de 14:00 CONFIRMED', async () => {
      // Dado
      const at = clinicInstant('2026-11-10 14:10');
      ctx.clock.current = at;
      const running = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 14:00'),
        durationMinutes: 60,
        status: 'CONFIRMED',
        contactName: 'Em Andamento',
      });
      const next = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 15:00'),
        durationMinutes: 30,
        status: 'CONFIRMED',
        contactName: 'Depois',
      });
      const runningBefore = await rowOf(running.id);
      // Quando: prévia
      const preview = await config.previewBlock(professionalId, TUESDAY_BLOCK);
      // Então
      expect(preview.affected).toEqual([
        affectedDto(
          next.id,
          '2026-11-10 15:00',
          '2026-11-10 15:30',
          'Depois',
          false,
        ),
      ]);
      // Quando: confirma
      await config.createBlock(professionalId, {
        ...TUESDAY_BLOCK,
        affectedIds: [next.id],
        keepIds: [],
      });
      // Então
      expect(await rowOf(running.id)).toEqual(runningBefore);
      const cancelled = await rowOf(next.id);
      expect(cancelled.status).toBe('CANCELLED');
      expect(cancelled.cancelReason).toBe('BLOCK');
      expect(cancelled.closedAt).toEqual(at);
      expect(await prisma.scheduleBlock.count()).toBe(1);
      expect(
        (await prisma.appointmentEvent.findMany()).map((e) => e.appointmentId),
      ).toEqual([next.id]);
    });

    // Foco item 5: bloqueio que cruza a meia-noite com encaixe em andamento.
    it('agora seg 23:40; CONFIRMED 23:30–00:30 (em andamento) e ter 00:30–01:00; bloqueio seg 23:00 → ter 02:00 → prévia só com o de 00:30; confirmar mantém o de 23:30', async () => {
      // Dado
      const at = clinicInstant('2026-11-09 23:40');
      ctx.clock.current = at;
      const running = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 23:30'),
        durationMinutes: 60,
        status: 'CONFIRMED',
        contactName: 'Encaixe',
      });
      const after = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 00:30'),
        durationMinutes: 30,
        status: 'CONFIRMED',
        contactName: 'Madrugada',
      });
      const runningBefore = await rowOf(running.id);
      const block: CreateBlockRequest = {
        kind: 'PERIOD',
        startAt: iso('2026-11-09 23:00'),
        endAt: iso('2026-11-10 02:00'),
      };
      // Quando: prévia
      const preview = await config.previewBlock(professionalId, block);
      // Então
      expect(preview).toEqual({
        startAt: iso('2026-11-09 23:00'),
        endAt: iso('2026-11-10 02:00'),
        affected: [
          affectedDto(
            after.id,
            '2026-11-10 00:30',
            '2026-11-10 01:00',
            'Madrugada',
            false,
          ),
        ],
      });
      // Quando: confirma
      await config.createBlock(professionalId, {
        ...block,
        affectedIds: [after.id],
        keepIds: [],
      });
      // Então
      expect(await rowOf(running.id)).toEqual(runningBefore);
      const cancelled = await rowOf(after.id);
      expect(cancelled.status).toBe('CANCELLED');
      expect(cancelled.cancelReason).toBe('BLOCK');
      expect(cancelled.closedAt).toEqual(at);
      expect(await prisma.scheduleBlock.count()).toBe(1);
    });

    // Caminho ok:false no meio do laço, de forma determinística: uma tx externa segura B com
    // FOR UPDATE; createBlock cancela A e fica esperando o lock de B; a tx externa move B para
    // fora do período e comita; o updateMany de B reavalia o WHERE na versão nova → count 0.
    it('ok:false no meio do laço: A já cancelado na tx, B movido para fora enquanto o laço espera o lock → BLOCK_AFFECTED_CHANGED com [A, C], rollback de A, nada criado nem emitido', async () => {
      // Dado
      const { a, b, c } = await makeABC();
      const aBefore = await rowOf(a.id);
      const cBefore = await rowOf(c.id);
      const blocksBefore = await prisma.scheduleBlock.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      let lockHeld!: () => void;
      const bLocked = new Promise<void>((r) => (lockHeld = r));
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const outer = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Appointment" WHERE "id" = ${b.id} FOR UPDATE`;
          lockHeld();
          await gate;
          await tx.appointment.update({
            where: { id: b.id },
            data: {
              startAt: clinicInstant('2026-11-10 09:00'),
              endAt: clinicInstant('2026-11-10 09:30'),
            },
          });
        },
        { timeout: 20_000, maxWait: 5_000 },
      );
      let blocked: Promise<unknown> | null = null;
      try {
        await bLocked;
        // Quando: createBlock cancela A e para no updateMany de B
        blocked = failureOf(
          config.createBlock(professionalId, {
            ...TUESDAY_BLOCK,
            affectedIds: [a.id, b.id, c.id],
            keepIds: [],
          }),
        );
        // Sincroniza pela espera real do lock (não por sleep cego).
        await waitForUpdateBlockedOnLock();
      } finally {
        release();
      }
      await outer;
      const err = await blocked;
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('BLOCK_AFFECTED_CHANGED');
      expect((err as DomainError).details).toEqual({
        affected: [
          affectedDto(
            a.id,
            '2026-11-10 13:30',
            '2026-11-10 14:00',
            'Ana',
            true,
          ),
          affectedDto(
            c.id,
            '2026-11-10 15:30',
            '2026-11-10 16:00',
            'Cida',
            false,
          ),
        ],
      });
      // A voltou (rollback do cancelamento feito na tx), C intacto, B só movido.
      expect(await rowOf(a.id)).toEqual(aBefore);
      expect(await rowOf(c.id)).toEqual(cBefore);
      const rowB = await rowOf(b.id);
      expect(rowB.status).toBe('CONFIRMED');
      expect(rowB.startAt).toEqual(clinicInstant('2026-11-10 09:00'));
      expect(rowB.endAt).toEqual(clinicInstant('2026-11-10 09:30'));
      expect(blocksBefore).toBe(0);
      expect(await prisma.scheduleBlock.count()).toBe(blocksBefore);
      expect(auditBefore).toBe(0);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(events.list()).toEqual([]);
    });

    // Bloqueio (com lock) × remarcar (sem lock) do mesmo B: o WHERE do cancelamento exige
    // a interseção com o bloqueio, então B nunca termina CANCELLED fora do período.
    it('corrida: createBlock [A,B,C] × remarcar B para ter 09:00 em paralelo → ou o bloqueio cancela B (remarcar dá INVALID_STATE) ou a remarcação vence e o bloqueio dá BLOCK_AFFECTED_CHANGED sem criar nada', async () => {
      // Dado
      const { a, b, c } = await makeABC();
      const events = capture();
      // Quando
      const [blocked, moved] = await Promise.allSettled([
        config.createBlock(professionalId, {
          ...TUESDAY_BLOCK,
          affectedIds: [a.id, b.id, c.id],
          keepIds: [],
        }),
        rescheduling.reschedule(professionalId, b.id, {
          startAt: iso('2026-11-10 09:00'),
          durationMinutes: 30,
          notifyPatient: false,
        }),
      ]);
      // Então
      const rowA = await rowOf(a.id);
      const rowB = await rowOf(b.id);
      const rowC = await rowOf(c.id);
      const auditTypes = (await prisma.appointmentEvent.findMany())
        .map((e) => e.type)
        .sort();
      const emittedNames = events
        .list()
        .map((e) => e.name)
        .sort();
      if (blocked.status === 'fulfilled') {
        // O bloqueio venceu: B cancelado no horário original; a remarcação vê CANCELLED.
        expect(moved.status).toBe('rejected');
        const err = (moved as PromiseRejectedResult).reason as unknown;
        expect(err).toBeInstanceOf(DomainError);
        expect((err as DomainError).code).toBe('INVALID_STATE');
        expect([rowA.status, rowB.status, rowC.status]).toEqual([
          'CANCELLED',
          'CANCELLED',
          'CANCELLED',
        ]);
        expect(rowB.startAt).toEqual(clinicInstant('2026-11-10 14:30'));
        expect(rowB.endAt).toEqual(clinicInstant('2026-11-10 15:00'));
        expect(await prisma.scheduleBlock.count()).toBe(1);
        expect(auditTypes).toEqual(['CANCELLED', 'CANCELLED', 'CANCELLED']);
        expect(emittedNames).toEqual([
          AppointmentEvents.Cancelled,
          AppointmentEvents.Cancelled,
          AppointmentEvents.Cancelled,
        ]);
      } else {
        // A remarcação venceu: nada do bloqueio aconteceu (rollback de tudo).
        expect(moved.status).toBe('fulfilled');
        const err = blocked.reason as unknown;
        expect(err).toBeInstanceOf(DomainError);
        expect((err as DomainError).code).toBe('BLOCK_AFFECTED_CHANGED');
        expect(
          (
            (err as DomainError).details as { affected: { id: string }[] }
          ).affected.map((x) => x.id),
        ).toEqual([a.id, c.id]);
        expect([rowA.status, rowB.status, rowC.status]).toEqual([
          'CONFIRMED',
          'CONFIRMED',
          'CONFIRMED',
        ]);
        expect(rowB.startAt).toEqual(clinicInstant('2026-11-10 09:00'));
        expect(await prisma.scheduleBlock.count()).toBe(0);
        expect(auditTypes).toEqual(['RESCHEDULED']);
        expect(emittedNames).toEqual([AppointmentEvents.Rescheduled]);
      }
      // Invariante: nunca B CANCELLED fora do bloqueio.
      if (rowB.status === 'CANCELLED') {
        expect(rowB.startAt.getTime()).toBeLessThan(
          clinicInstant('2026-11-10 16:30').getTime(),
        );
        expect(rowB.endAt.getTime()).toBeGreaterThan(
          clinicInstant('2026-11-10 13:30').getTime(),
        );
      }
    });

    // CA-2.22 (limite): Dado um bloqueio que intersecta 201 agendamentos CONFIRMED futuros,
    // quando ela pede a prévia ou confirma, então a resposta é 422 BLOCK_TOO_MANY_AFFECTED,
    // nenhum bloqueio é criado e nenhum agendamento muda; com exatamente 200, a prévia lista
    // os 200.
    it('[CA-2.22] 201 CONFIRMED futuros no período → previewBlock lança BLOCK_TOO_MANY_AFFECTED', async () => {
      // Dado
      await makeRun(201);
      // Quando
      const err = await failureOf(
        config.previewBlock(professionalId, WEEK_BLOCK),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('BLOCK_TOO_MANY_AFFECTED');
    });

    it('[CA-2.22] 201 CONFIRMED futuros no período → createBlock com os 201 ids lança BLOCK_TOO_MANY_AFFECTED, nenhum bloqueio, nenhum agendamento alterado, nenhum evento', async () => {
      // Dado
      const ids = await makeRun(201);
      const rowsBefore = await prisma.appointment.findMany({
        orderBy: { startAt: 'asc' },
      });
      expect(rowsBefore).toHaveLength(201);
      const blocksBefore = await prisma.scheduleBlock.count();
      const auditBefore = await prisma.appointmentEvent.count();
      const events = capture();
      // Quando
      const err = await failureOf(
        config.createBlock(professionalId, {
          ...WEEK_BLOCK,
          affectedIds: ids,
          keepIds: [],
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('BLOCK_TOO_MANY_AFFECTED');
      expect(blocksBefore).toBe(0);
      expect(await prisma.scheduleBlock.count()).toBe(blocksBefore);
      expect(auditBefore).toBe(0);
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(
        await prisma.appointment.findMany({ orderBy: { startAt: 'asc' } }),
      ).toEqual(rowsBefore);
      expect(events.list()).toEqual([]);
    });

    it('[CA-2.22] exatamente 200 CONFIRMED futuros no período → previewBlock lista os 200, por horário', async () => {
      // Dado
      const ids = await makeRun(200);
      // Quando
      const preview = await config.previewBlock(professionalId, WEEK_BLOCK);
      // Então
      expect(preview.startAt).toBe(iso('2026-11-10 00:00'));
      expect(preview.endAt).toBe(iso('2026-11-15 00:00'));
      expect(preview.affected.map((x) => x.id)).toEqual(ids);
    });
  });

  describe('[RN-44] apagar bloqueio não ressuscita nada', () => {
    // CA-2.13: Dado um bloqueio que cancelou agendamentos, quando ela apaga o bloqueio, então
    // os agendamentos continuam CANCELLED (RN-44).
    it('[CA-2.13] depois do bloqueio que cancelou A, B e C, apagar o bloqueio → os três continuam CANCELLED e nenhum AppointmentEvent novo', async () => {
      // Dado: o cenário do CA-2.11 confirmado
      const { a, b, c } = await makeABC();
      const block = await config.createBlock(professionalId, {
        ...TUESDAY_BLOCK,
        affectedIds: [a.id, b.id, c.id],
        keepIds: [],
      });
      const rowsBefore = await Promise.all([a, b, c].map((x) => rowOf(x.id)));
      expect(rowsBefore.map((r) => r.status)).toEqual([
        'CANCELLED',
        'CANCELLED',
        'CANCELLED',
      ]);
      const auditBefore = await prisma.appointmentEvent.count();
      expect(auditBefore).toBe(3);
      const events = capture();
      // Quando
      await config.deleteBlock(professionalId, block.id);
      // Então
      expect(await prisma.scheduleBlock.count()).toBe(0);
      expect(await Promise.all([a, b, c].map((x) => rowOf(x.id)))).toEqual(
        rowsBefore,
      );
      expect(await prisma.appointmentEvent.count()).toBe(auditBefore);
      expect(events.list()).toEqual([]);
    });
  });
});
