import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { PatientCancellationService } from '../../../src/scheduling/application/patient-cancellation.service';
import { AppointmentRepository } from '../../../src/scheduling/infra/appointment.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import { captureEvents } from '../../support/events';
import { makeAppointment, seedProfessional } from '../../support/factories';

// Apoio: força a intercalação "outra transação commita entre a leitura do link e o UPDATE",
// que o Promise.all das corridas de aceite não garante.
describe('Cancelamento pelo link — corrida perdida depois da leitura', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let cancelling: PatientCancellationService;
  let repository: AppointmentRepository;
  let professionalId: string;

  const now = clinicInstant('2026-11-02 08:00');

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
    cancelling = ctx.app.get(PatientCancellationService);
    repository = ctx.app.get(AppointmentRepository);
  });

  beforeEach(async () => {
    ctx.clock.current = now;
    await truncateAll(prisma);
    ({ professionalId } = await seedProfessional(prisma));
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await truncateAll(prisma);
    await ctx.app.close();
  });

  const makeLinked = async (status: 'PENDING' | 'CONFIRMED') => {
    const token = randomUUID().padEnd(43, 'r');
    const { id } = await makeAppointment(prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-09 08:00'),
      createdAt: clinicInstant('2026-11-07 10:00'),
      status,
      source: 'PUBLIC',
      cancellationToken: token,
    });
    return { id, token };
  };

  /** A primeira busca do link devolve a linha antiga, com `meanwhile` já commitado. */
  const afterFirstRead = (meanwhile: () => Promise<unknown>) => {
    const original: AppointmentRepository['findByCancellationToken'] =
      repository.findByCancellationToken.bind(repository);
    jest
      .spyOn(repository, 'findByCancellationToken')
      .mockImplementationOnce(async (...args) => {
        const stale = await original(...args);
        await meanwhile();
        return stale;
      });
  };
  const job = (id: string, at: Date) =>
    prisma.$transaction((tx) =>
      repository.cancelForApprovalTimeout(tx, id, at),
    );

  it('[RN-54] T5b que perde para o job → 200 APPROVAL_TIMEOUT, sem segundo evento', async () => {
    const a = await makeLinked('PENDING');
    const at = clinicInstant('2026-11-08 08:02');
    ctx.clock.current = at;
    afterFirstRead(() => job(a.id, at));
    const events = captureEvents(ctx.app);
    try {
      expect(await cancelling.confirm(a.token)).toEqual({
        status: 'CANCELLED',
        cancelReason: 'APPROVAL_TIMEOUT',
      });
      expect(events.list()).toEqual([]);
    } finally {
      events.restore();
    }
    expect(await prisma.appointmentEvent.count()).toBe(1);
  });

  it('[RN-50] T5 que perde para o job → 409 INVALID_STATE, sem cancelamento do paciente', async () => {
    const a = await makeLinked('PENDING');
    ctx.clock.current = clinicInstant('2026-11-08 07:59');
    afterFirstRead(() => job(a.id, clinicInstant('2026-11-08 08:00')));
    await expect(cancelling.confirm(a.token)).rejects.toMatchObject({
      code: 'INVALID_STATE',
      details: { currentStatus: 'CANCELLED' },
    });
    expect(await prisma.appointmentEvent.count()).toBe(1);
  });

  it('link rotacionado entre a leitura e o UPDATE (spec 10.4) → INVALID_LINK, nada cancelado', async () => {
    const a = await makeLinked('CONFIRMED');
    afterFirstRead(() =>
      prisma.appointment.update({
        where: { id: a.id },
        data: { cancellationToken: randomUUID() },
      }),
    );
    await expect(cancelling.confirm(a.token)).rejects.toMatchObject({
      code: 'INVALID_LINK',
    });
    expect(
      (await prisma.appointment.findUniqueOrThrow({ where: { id: a.id } }))
        .status,
    ).toBe('CONFIRMED');
    expect(await prisma.appointmentEvent.count()).toBe(0);
  });
});
