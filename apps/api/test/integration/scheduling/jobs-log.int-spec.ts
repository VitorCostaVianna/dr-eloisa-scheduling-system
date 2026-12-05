import { PrismaService } from '../../../src/prisma/prisma.service';
import { AppointmentRepository } from '../../../src/scheduling/infra/appointment.repository';
import { ApprovalDeadlineJob } from '../../../src/scheduling/jobs/approval-deadline.job';
import { PurgeJob } from '../../../src/scheduling/jobs/purge.job';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant, FixedClock } from '../../support/clock';
import { truncateAll } from '../../support/db';
import {
  makeAppointment,
  makePatient,
  seedProfessional,
} from '../../support/factories';
import { captureLogs } from '../../support/logs';

// Os jobs de ponta a ponta (classe → serviço → banco → log). As asserções comparam rótulos,
// nunca valores.
describe('Log dos jobs — integração', () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let logs: ReturnType<typeof captureLogs>;
  let professionalId: string;

  const now = clinicInstant('2026-11-16 08:00');
  const secrets: Record<string, string> = {
    nome: 'Zuleica',
    'e-mail': 'zuleica.marcador',
    telefone: '31977776666',
    observação: 'observacao-marcador',
    token: 'tokenMarcador',
  };
  const leaked = () =>
    Object.entries(secrets)
      .filter(([, v]) => logs.text().includes(v))
      .map(([label]) => label);
  const finished = () =>
    logs
      .text()
      .split('\n')
      .filter((l) => l.includes('job.finished'))
      .map((l) => JSON.parse(l) as Record<string, unknown>);

  const make = async (
    startAt: string,
    status: 'PENDING' | 'CANCELLED',
    suffix: string,
  ) => {
    const patient = await makePatient(prisma, {
      name: 'Zuleica Marcador',
      phone: `+55${secrets.telefone}${suffix}`,
      email: 'zuleica.marcador@example.com',
    });
    return makeAppointment(prisma, {
      professionalId,
      patientId: patient.id,
      startAt: clinicInstant(startAt),
      createdAt: clinicInstant('2026-11-01 08:00'),
      status,
      closedAt:
        status === 'CANCELLED' ? clinicInstant('2026-11-01 09:00') : null,
      contactName: 'Zuleica Marcador',
      contactEmail: 'zuleica.marcador@example.com',
      notes: 'observacao-marcador',
      cancellationToken: `tokenMarcador${suffix}`,
    });
  };

  beforeAll(async () => {
    ctx = await createTestApp({ clock: new FixedClock(now) });
    prisma = ctx.prisma;
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    ({ professionalId } = await seedProfessional(prisma));
    logs = captureLogs(ctx.app);
  });

  afterEach(() => {
    logs.restore();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await ctx.app.close();
  });

  it('[RN-23] approval-deadline: job.finished com contagens, inclusive failed, sem dado pessoal nem a mensagem do erro', async () => {
    await make('2026-11-16 09:00', 'PENDING', '1');
    await make('2026-11-16 10:00', 'PENDING', '2');
    const repository = ctx.app.get(AppointmentRepository);
    const original: AppointmentRepository['recordEvent'] =
      repository.recordEvent.bind(repository);
    let first = true;
    jest.spyOn(repository, 'recordEvent').mockImplementation((tx, e) => {
      if (first) {
        first = false;
        return Promise.reject(
          new Error('falha de Zuleica zuleica.marcador@example.com'),
        );
      }
      return original(tx, e);
    });

    await ctx.app.get(ApprovalDeadlineJob).handle();

    expect(finished()).toHaveLength(1);
    expect(finished()[0]).toMatchObject({
      job: 'approval-deadline',
      cancelled: 1,
      expired: 0,
      failed: 1,
      durationMs: expect.any(Number) as number,
    });
    expect(leaked()).toEqual([]);
  });

  it('[RN-70] purge: job.finished com contagens, sem dado pessoal', async () => {
    await make('2026-11-05 09:00', 'CANCELLED', '3');

    await ctx.app.get(PurgeJob).handle();

    expect(await prisma.appointment.count()).toBe(0);
    expect(finished()).toHaveLength(1);
    expect(finished()[0]).toMatchObject({
      job: 'purge',
      purgedAppointments: 1,
      purgedPatients: 1,
      durationMs: expect.any(Number) as number,
    });
    expect(leaked()).toEqual([]);
  });
});
