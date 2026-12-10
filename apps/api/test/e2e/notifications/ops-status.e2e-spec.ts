import type { OpsStatusResponse } from '@sistema-agendamento/shared-types';
import request from 'supertest';
import { ReminderPlannerService } from '../../../src/notifications/application/reminder-planner.service';
import { DispatchJob } from '../../../src/notifications/jobs/dispatch.job';
import { ReminderJob } from '../../../src/notifications/jobs/reminder.job';
import { ApprovalDeadlineJob } from '../../../src/scheduling/jobs/approval-deadline.job';
import { PurgeJob } from '../../../src/scheduling/jobs/purge.job';
import { createTestApp, loginAsDentist, type TestApp } from '../../support/app';
import { BASE_NOW, clinicInstant } from '../../support/clock';
import { truncateAll } from '../../support/db';
import {
  makeAppointment,
  makeNotification,
  seedProfessional,
} from '../../support/factories';

describe('GET /ops/status (e2e)', () => {
  let ctx: TestApp;
  let cookie: string[];
  let appointmentId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    await truncateAll(ctx.prisma);
    const { professionalId } = await seedProfessional(ctx.prisma);
    cookie = await loginAsDentist(ctx.app);
    ({ id: appointmentId } = await makeAppointment(ctx.prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-09 10:00'),
    }));
  });

  beforeEach(async () => {
    ctx.clock.current = BASE_NOW;
    await ctx.prisma.notification.deleteMany();
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  const get = () => request(ctx.app.getHttpServer()).get('/ops/status');
  const read = async () => {
    const res = await get().set('Cookie', cookie).expect(200);
    return res.body as OpsStatusResponse;
  };

  const row = (
    key: string,
    status: 'PENDING' | 'SENT' | 'FAILED',
    createdAt: string,
  ) =>
    makeNotification(ctx.prisma, {
      appointmentId,
      dedupeKey: key,
      status,
      createdAt: clinicInstant(createdAt),
      nextAttemptAt: clinicInstant(createdAt),
    });

  it('sem sessão responde 401', async () => {
    await get().expect(401);
  });

  it('fila vazia: zero falhas, sem pendente, e só os três campos do contrato', async () => {
    const body = await read();
    expect(body).toEqual({
      failedNotifications: 0,
      oldestPendingAt: null,
      jobs: expect.any(Array) as unknown,
    });
  });

  it('conta só FAILED: SKIPPED_STALE, enviadas e pendentes ficam fora', async () => {
    await row('f1', 'FAILED', '2026-10-30 09:00');
    await row('f2', 'FAILED', '2026-10-31 09:00');
    await row('sent', 'SENT', '2026-10-31 09:00');
    const stale = await row('stale', 'SENT', '2026-10-31 09:00');
    await ctx.prisma.notification.update({
      where: { id: stale.id },
      data: { lastError: 'SKIPPED_STALE' },
    });
    await row('pending', 'PENDING', '2026-11-01 09:00');

    expect((await read()).failedNotifications).toBe(2);
  });

  it('oldestPendingAt é o createdAt da PENDING mais antiga (não de FAILED ou SENT)', async () => {
    await row('old-failed', 'FAILED', '2026-10-01 09:00');
    await row('old-sent', 'SENT', '2026-10-02 09:00');
    await row('newer', 'PENDING', '2026-11-01 11:00');
    await row('oldest', 'PENDING', '2026-11-01 08:00');

    expect((await read()).oldestPendingAt).toBe(
      clinicInstant('2026-11-01 08:00').toISOString(),
    );
  });

  // A memória dos jobs é do processo: este caso vem antes de qualquer run bem-sucedido.
  it('job que falhou não aparece como concluído', async () => {
    jest
      .spyOn(ctx.app.get(ReminderPlannerService), 'run')
      .mockRejectedValue(new Error('boom'));
    await ctx.app.get(ReminderJob).handle();

    expect((await read()).jobs.map((j) => j.job)).not.toContain(
      'reminder-planner',
    );
  });

  it('jobs traz um item por job concluído, com finishedAt ISO', async () => {
    await ctx.app.get(DispatchJob).handle();
    await ctx.app.get(ReminderJob).handle();
    await ctx.app.get(ApprovalDeadlineJob).handle();
    await ctx.app.get(PurgeJob).handle();
    // Segundo run do mesmo job: continua um item só.
    await ctx.app.get(DispatchJob).handle();

    const { jobs } = await read();
    expect(jobs.map((j) => j.job).sort()).toEqual([
      'approval-deadline',
      'notification-dispatch',
      'purge',
      'reminder-planner',
    ]);
    for (const job of jobs) {
      expect(Object.keys(job).sort()).toEqual(['finishedAt', 'job']);
      expect(new Date(job.finishedAt).toISOString()).toBe(job.finishedAt);
    }
  });
});
