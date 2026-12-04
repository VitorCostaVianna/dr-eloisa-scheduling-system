import { randomUUID } from 'node:crypto';
import type { AppointmentStatus } from '@prisma/client';
import { DomainError } from '../../../src/common/errors/domain-error';
import { PrismaService } from '../../../src/prisma/prisma.service';
import type { AppointmentView } from '../../../src/scheduling/application/direct-booking.service';
import { EditAppointmentContactService } from '../../../src/scheduling/application/edit-appointment-contact.service';
import { AppointmentEvents } from '../../../src/scheduling/contracts/appointment-events';
import { toAppointmentDto } from '../../../src/scheduling/http/presenters/appointment.presenter';
import { AppointmentRepository } from '../../../src/scheduling/infra/appointment.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import {
  makeAppointment,
  makePatient,
  seedProfessional,
} from '../../support/factories';

// Caso de uso real (T13) contra o Postgres de teste; "agora" = segunda 09/11 08:00.
describe('Editar contato e observação (T13) — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let editing: EditAppointmentContactService;
  let repo: AppointmentRepository;
  let professionalId: string;

  const now = clinicInstant('2026-11-09 08:00');
  const TOKEN = /^[A-Za-z0-9_-]{43}$/;

  /** Rejeição como valor: o teste afirma sobre o erro, não só que lançou. */
  const failureOf = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => null,
      (e: unknown) => e,
    );

  const contactUpdatedEvents = (events: ReturnType<typeof captureEvents>) =>
    events.list().filter((e) => e.name === AppointmentEvents.ContactUpdated);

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
    editing = ctx.app.get(EditAppointmentContactService);
    repo = ctx.app.get(AppointmentRepository);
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

  describe('[RN-38] editar contato e observação', () => {
    // CA-2.18: Dado um CONFIRMED futuro, quando ela corrige contactName e notes, então os
    // valores mudam, o Patient não muda, existe um AppointmentEvent contact_updated (sem os
    // valores) e nenhum e-mail é gerado.
    it('[CA-2.18] CONFIRMED futuro de "Maria"; contactName "Maria Souza" e notes "Trazer exame" → valores mudam, Patient idêntico, um CONTACT_UPDATED sem valores, nenhuma Notification', async () => {
      // Dado
      const patient = await makePatient(prisma, {
        phone: '+5511988887777',
        name: 'Maria',
        email: 'maria@cadastro.com',
      });
      const a = await makeAppointment(prisma, {
        professionalId,
        patientId: patient.id,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        contactName: 'Maria',
      });
      const patientBefore = await prisma.patient.findUniqueOrThrow({
        where: { id: patient.id },
      });
      const before = await rowOf(a.id);
      const notificationsBefore = await prisma.notification.count();
      const events = capture();
      // Quando
      const view = await editing.editContact(professionalId, a.id, {
        contactName: 'Maria Souza',
        notes: 'Trazer exame',
      });
      // Então: agendamento com os novos valores, o resto igual
      const row = await rowOf(a.id);
      expect(row).toEqual({
        ...before,
        contactName: 'Maria Souza',
        notes: 'Trazer exame',
        updatedAt: row.updatedAt,
      });
      // Então: Patient intocado (RN-38; atualizar cadastro é a RN-15)
      expect(
        await prisma.patient.findUniqueOrThrow({ where: { id: patient.id } }),
      ).toEqual(patientBefore);
      // Então: exatamente um AppointmentEvent CONTACT_UPDATED, sem horários
      const audit = await prisma.appointmentEvent.findMany();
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
      // AppointmentEvent.seq é BigInt: JSON.stringify precisa do conversor.
      const trail = JSON.stringify(audit, (_, v: unknown) =>
        typeof v === 'bigint' ? v.toString() : v,
      );
      expect(trail).not.toContain('Maria Souza');
      expect(trail).not.toContain('Trazer exame');
      // Então: um evento de domínio sem os valores
      const emitted = contactUpdatedEvents(events);
      expect(emitted).toHaveLength(1);
      expect(emitted[0].payload).toEqual({
        appointmentId: a.id,
        auditEventId: audit[0].id,
        occurredAt: now.toISOString(),
        actor: 'DENTIST',
      });
      expect(events.list()).toHaveLength(1);
      // Então: nenhum e-mail
      expect(notificationsBefore).toBe(0);
      expect(await prisma.notification.count()).toBe(0);
      // Então: resposta
      expect(asDto(view)).toMatchObject({
        id: a.id,
        status: 'CONFIRMED',
        contactName: 'Maria Souza',
        notes: 'Trazer exame',
        patient: { id: patient.id, name: 'Maria', phone: '+5511988887777' },
      });
      expect(asDto(view)).not.toHaveProperty('cancellationToken');
    });

    // Decisão 1: nada mudou → devolve como está, sem AppointmentEvent e sem evento.
    it('mesmos nome, e-mail e notes → agendamento inalterado, sem AppointmentEvent e sem evento', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        contactName: 'Maria',
        contactEmail: 'maria@x.com',
        cancellationToken: 'T1'.padEnd(43, 'a'),
        notes: 'Trazer exame',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando: valores iguais depois de normalizar (trim, minúsculas)
      const view = await editing.editContact(professionalId, a.id, {
        contactName: '  Maria  ',
        contactEmail: 'maria@x.com',
        notes: 'Trazer exame',
      });
      // Então
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
      expect(asDto(view)).toMatchObject({
        id: a.id,
        contactName: 'Maria',
        contactEmail: 'maria@x.com',
        notes: 'Trazer exame',
      });
    });

    // Decisão 3: notes aceita quebra de linha; CRLF vira LF.
    it('notes com CRLF → gravado com LF', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
      });
      // Quando
      await editing.editContact(professionalId, a.id, {
        notes: 'linha 1\r\nlinha 2\nlinha 3',
      });
      // Então
      expect((await rowOf(a.id)).notes).toBe('linha 1\nlinha 2\nlinha 3');
    });

    it('notes null → observação removida', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        notes: 'Trazer exame',
      });
      // Quando
      await editing.editContact(professionalId, a.id, { notes: null });
      // Então
      expect((await rowOf(a.id)).notes).toBeNull();
      expect(await prisma.appointmentEvent.count()).toBe(1);
    });

    // RN-11: nome com 2..100 caracteres DEPOIS do trim (a borda vê o texto cru).
    it('contactName "  M  " (1 caractere após trim) → VALIDATION_FAILED só com contactName, inalterado', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        contactName: 'Maria',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const err = await failureOf(
        editing.editContact(professionalId, a.id, { contactName: '  M  ' }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('VALIDATION_FAILED');
      expect((err as DomainError).details).toEqual({ fields: ['contactName'] });
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    it('id inexistente → NOT_FOUND', async () => {
      const err = await failureOf(
        editing.editContact(professionalId, randomUUID(), {
          contactName: 'Maria Souza',
        }),
      );
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('NOT_FOUND');
      expect(await prisma.appointmentEvent.count()).toBe(0);
    });

    // Corrida edição × cancelamento (a edição trava a linha; o updateMany condicional do
    // cancelamento espera e decide). O cancelamento sai direto pelo repositório: o caso de
    // uso T11 é da Tarefa 7.
    it('corrida: edição e cancelamento em paralelo → resultado consistente com a ordem', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        contactName: 'Maria',
      });
      const events = capture();
      // Quando
      const [edit, cancel] = await Promise.allSettled([
        editing.editContact(professionalId, a.id, {
          contactName: 'Maria Souza',
        }),
        prisma.$transaction((tx) =>
          repo.transition(tx, {
            professionalId,
            id: a.id,
            from: ['CONFIRMED'],
            data: {
              status: 'CANCELLED',
              cancelledBy: 'DENTIST',
              cancelReason: 'DENTIST',
              closedAt: now,
            },
            event: {
              type: 'CANCELLED',
              actor: 'DENTIST',
              toStatus: 'CANCELLED',
            },
          }),
        ),
      ]);
      // Então: o cancelamento sempre vence (a edição não muda status)
      expect(cancel.status).toBe('fulfilled');
      expect(cancel.status === 'fulfilled' && cancel.value.ok).toBe(true);
      const row = await rowOf(a.id);
      expect(row.status).toBe('CANCELLED');
      const audit = await prisma.appointmentEvent.findMany({
        where: { appointmentId: a.id },
        orderBy: { createdAt: 'asc' },
      });
      if (edit.status === 'fulfilled') {
        // A edição veio antes: aplicada, e o cancelamento partiu dela
        expect(row.contactName).toBe('Maria Souza');
        expect(audit.map((e) => e.type).sort()).toEqual([
          'CANCELLED',
          'CONTACT_UPDATED',
        ]);
        expect(contactUpdatedEvents(events)).toHaveLength(1);
      } else {
        // O cancelamento veio antes: a edição dá INVALID_STATE e nada dela fica
        expect(edit.reason).toBeInstanceOf(DomainError);
        expect((edit.reason as DomainError).code).toBe('INVALID_STATE');
        expect((edit.reason as DomainError).details).toEqual({
          currentStatus: 'CANCELLED',
        });
        expect(row.contactName).toBe('Maria');
        expect(audit.map((e) => e.type)).toEqual(['CANCELLED']);
        expect(contactUpdatedEvents(events)).toEqual([]);
      }
    });

    // RN-52: duas edições concorrentes não perdem atualização nem deixam e-mail sem token
    // (ou token sem e-mail). O lock de linha as põe em série: as duas vencem.
    it('corrida: duas edições em paralelo (notes × contactEmail) → ambas aplicadas, e-mail com token, um CONTACT_UPDATED por edição', async () => {
      // Dado: CONFIRMED futuro sem e-mail
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        contactName: 'Maria',
        contactEmail: null,
      });
      expect((await rowOf(a.id)).cancellationToken).toBeNull();
      const events = capture();
      // Quando
      const results = await Promise.allSettled([
        editing.editContact(professionalId, a.id, { notes: 'x' }),
        editing.editContact(professionalId, a.id, {
          contactEmail: 'maria@x.com',
        }),
      ]);
      // Então: as duas aplicadas
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      const row = await rowOf(a.id);
      // Então: linha coerente (RN-52): e-mail ⇔ token
      if (row.contactEmail !== null) {
        expect(row.cancellationToken).toMatch(TOKEN);
      } else {
        expect(row.cancellationToken).toBeNull();
      }
      // Então: nenhuma atualização perdida
      expect(row.notes).toBe('x');
      expect(row.contactEmail).toBe('maria@x.com');
      expect(row.cancellationToken).toMatch(TOKEN);
      expect(row.contactName).toBe('Maria');
      expect(row.status).toBe('CONFIRMED');
      // Então: um CONTACT_UPDATED por edição aplicada
      const audit = await prisma.appointmentEvent.findMany({
        where: { appointmentId: a.id },
      });
      expect(audit.map((e) => e.type)).toEqual([
        'CONTACT_UPDATED',
        'CONTACT_UPDATED',
      ]);
      expect(contactUpdatedEvents(events)).toHaveLength(2);
      expect(
        new Set(
          contactUpdatedEvents(events).map(
            (e) => (e.payload as { auditEventId: string }).auditEventId,
          ),
        ),
      ).toEqual(new Set(audit.map((e) => e.id)));
      expect(await prisma.notification.count()).toBe(0);
    });
  });

  describe('[RN-38] e-mail e cancellationToken', () => {
    // CA-2.19: Dado um CONFIRMED futuro sem e-mail, quando ela inclui maria@x.com, então
    // cancellationToken passa a existir e nenhum e-mail é enviado nesse momento; na fatia 4,
    // o próximo e-mail (ex.: remarcação com aviso, lembrete) vai para maria@x.com com o link.
    it('[CA-2.19] CONFIRMED futuro sem e-mail; incluir maria@x.com → token de 43 caracteres, nenhuma Notification', async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        contactEmail: null,
      });
      const before = await rowOf(a.id);
      expect(before.contactEmail).toBeNull();
      expect(before.cancellationToken).toBeNull();
      const notificationsBefore = await prisma.notification.count();
      // Quando
      const view = await editing.editContact(professionalId, a.id, {
        contactEmail: 'maria@x.com',
      });
      // Então
      const row = await rowOf(a.id);
      expect(row.contactEmail).toBe('maria@x.com');
      expect(row.cancellationToken).toMatch(TOKEN);
      expect(row.status).toBe('CONFIRMED');
      expect(notificationsBefore).toBe(0);
      expect(await prisma.notification.count()).toBe(0);
      expect(await prisma.appointmentEvent.count()).toBe(1);
      expect(JSON.stringify(asDto(view))).not.toContain(row.cancellationToken);
    });

    // CA-2.20: Dado um CONFIRMED com e-mail e token T1, quando ela troca o e-mail, então o
    // token vira T2 ≠ T1, e o link com T1 passa a dar "link inválido". Quando ela remove o
    // e-mail, o token vira nulo.
    it('[CA-2.20] e-mail com token T1; trocar para outra@x.com → T2 ≠ T1 e T1 não acha nada; remover (null) → token nulo', async () => {
      // Dado
      const t1 = 'T1'.padEnd(43, 'x');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        contactEmail: 'maria@x.com',
        cancellationToken: t1,
      });
      // Quando: troca o e-mail
      await editing.editContact(professionalId, a.id, {
        contactEmail: 'outra@x.com',
      });
      // Então
      const rotated = await rowOf(a.id);
      expect(rotated.contactEmail).toBe('outra@x.com');
      expect(rotated.cancellationToken).toMatch(TOKEN);
      expect(rotated.cancellationToken).not.toBe(t1);
      expect(
        await prisma.appointment.findUnique({
          where: { cancellationToken: t1 },
        }),
      ).toBeNull();
      // Quando: remove o e-mail
      await editing.editContact(professionalId, a.id, { contactEmail: null });
      // Então
      const cleared = await rowOf(a.id);
      expect(cleared.contactEmail).toBeNull();
      expect(cleared.cancellationToken).toBeNull();
      expect(
        await prisma.appointment.findUnique({
          where: { cancellationToken: rotated.cancellationToken! },
        }),
      ).toBeNull();
      expect(await prisma.appointmentEvent.count()).toBe(2);
      expect(await prisma.notification.count()).toBe(0);
    });

    it('[CA-2.20] trocar só a caixa (MARIA@X.COM) → normaliza para o mesmo e-mail e o token T1 é mantido', async () => {
      // Dado
      const t1 = 'T1'.padEnd(43, 'y');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        contactEmail: 'maria@x.com',
        cancellationToken: t1,
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      await editing.editContact(professionalId, a.id, {
        contactEmail: '  MARIA@X.COM ',
      });
      // Então: mesmo e-mail normalizado → nada mudou (Decisão 1), token mantido
      const row = await rowOf(a.id);
      expect(row.contactEmail).toBe('maria@x.com');
      expect(row.cancellationToken).toBe(t1);
      expect(row).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    it("[CA-2.20] contactEmail '' remove o e-mail e anula o token", async () => {
      // Dado
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        contactEmail: 'maria@x.com',
        cancellationToken: 'T1'.padEnd(43, 'z'),
      });
      // Quando
      await editing.editContact(professionalId, a.id, { contactEmail: '' });
      // Então
      const row = await rowOf(a.id);
      expect(row.contactEmail).toBeNull();
      expect(row.cancellationToken).toBeNull();
    });

    it('trocar nome sem tocar no e-mail → token mantido', async () => {
      // Dado
      const t1 = 'T1'.padEnd(43, 'w');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-10 10:00'),
        status: 'CONFIRMED',
        contactEmail: 'maria@x.com',
        cancellationToken: t1,
      });
      // Quando
      await editing.editContact(professionalId, a.id, {
        contactName: 'Maria Souza',
      });
      // Então
      const row = await rowOf(a.id);
      expect(row.contactName).toBe('Maria Souza');
      expect(row.contactEmail).toBe('maria@x.com');
      expect(row.cancellationToken).toBe(t1);
    });
  });

  // Nesta fatia só CONFIRMED futuro é editável; PENDING (com a guarda de prazo RN-26 e o
  // 409 APPROVAL_EXPIRED) chega na fatia 3.
  describe('[RN-38] só CONFIRMED futuro (PENDING na fatia 3)', () => {
    it('PENDING aberto sem mudança nenhuma também é recusado (até a Tarefa 4)', async () => {
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-11 10:00'),
        status: 'PENDING',
        source: 'PUBLIC',
        createdAt: clinicInstant('2026-11-09 07:00'),
        contactName: 'Maria',
      });
      const err = await failureOf(
        editing.editContact(professionalId, a.id, { contactName: 'Maria' }),
      );
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('INVALID_STATE');
    });

    // CA-2.21: Dado um agendamento já iniciado ou encerrado, quando ela tenta editar contato
    // ou observação, então 422 ALREADY_STARTED (já iniciado) ou 409 INVALID_STATE
    // (encerrado) (decisão de design).
    it('[CA-2.21] agora 10:00; CONFIRMED que começou às 09:30 → ALREADY_STARTED, inalterado e sem evento', async () => {
      // Dado
      ctx.clock.current = clinicInstant('2026-11-09 10:00');
      const a = await makeAppointment(prisma, {
        professionalId,
        startAt: clinicInstant('2026-11-09 09:30'),
        status: 'CONFIRMED',
        contactName: 'Maria',
      });
      const before = await rowOf(a.id);
      const events = capture();
      // Quando
      const err = await failureOf(
        editing.editContact(professionalId, a.id, {
          contactName: 'Maria Souza',
        }),
      );
      // Então
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('ALREADY_STARTED');
      expect(await rowOf(a.id)).toEqual(before);
      expect(await prisma.appointmentEvent.count()).toBe(0);
      expect(events.list()).toEqual([]);
    });

    it.each<[AppointmentStatus, string, string | null]>([
      ['CANCELLED', '2026-11-10 10:00', '2026-11-06 11:00'],
      ['COMPLETED', '2026-11-06 10:00', '2026-11-06 11:00'],
      ['NO_SHOW', '2026-11-06 10:00', '2026-11-06 11:00'],
      // PENDING futuro, pedido feito há 1h (dentro do prazo): ainda não editável nesta fatia
      ['PENDING', '2026-11-11 10:00', null],
    ])(
      '[CA-2.21] %s (início %s) → INVALID_STATE com currentStatus, inalterado e sem evento',
      async (status, start, closedAt) => {
        // Dado
        const a = await makeAppointment(prisma, {
          professionalId,
          startAt: clinicInstant(start),
          status,
          closedAt: closedAt ? clinicInstant(closedAt) : null,
          ...(status === 'PENDING'
            ? { source: 'PUBLIC', createdAt: clinicInstant('2026-11-09 07:00') }
            : {}),
          contactName: 'Maria',
          notes: 'Trazer exame',
        });
        const before = await rowOf(a.id);
        const events = capture();
        // Quando
        const err = await failureOf(
          editing.editContact(professionalId, a.id, {
            contactName: 'Maria Souza',
            notes: 'Outra coisa',
          }),
        );
        // Então
        expect(err).toBeInstanceOf(DomainError);
        expect((err as DomainError).code).toBe('INVALID_STATE');
        expect((err as DomainError).details).toEqual({
          currentStatus: status,
        });
        expect(await rowOf(a.id)).toEqual(before);
        expect(await prisma.appointmentEvent.count()).toBe(0);
        expect(events.list()).toEqual([]);
      },
    );
  });
});
