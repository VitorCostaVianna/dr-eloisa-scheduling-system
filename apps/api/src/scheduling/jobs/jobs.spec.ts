import { Logger } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { FixedClock, clinicInstant } from '../../../test/support/clock';
import { lastJobRuns } from '../../common/scheduler/job-runner';
import { schedulerImports } from '../../common/scheduler/scheduler-imports';
import { CLOCK } from '../../common/time/clock';
import {
  CLINIC_TIME_ZONE,
  instantAt,
  localDateOf,
} from '../../common/time/clinic-time';
import { AppointmentPurgeService } from '../application/appointment-purge.service';
import { ApprovalDeadlineSweeper } from '../application/approval-deadline.sweeper';
import { ApprovalDeadlineJob } from './approval-deadline.job';
import { PurgeJob } from './purge.job';

const now = clinicInstant('2026-11-08 08:00');

const CASES = [
  {
    name: 'approval-deadline',
    result: { cancelled: 2, expired: 1, failed: 1 },
    build: (run: jest.Mock) =>
      new ApprovalDeadlineJob(
        { run } as unknown as ApprovalDeadlineSweeper,
        new FixedClock(now),
      ),
  },
  {
    name: 'purge',
    result: { purgedAppointments: 3, purgedPatients: 2 },
    build: (run: jest.Mock) =>
      new PurgeJob(
        { run } as unknown as AppointmentPurgeService,
        new FixedClock(now),
      ),
  },
];

describe.each(CASES)('job $name (arquitetura 2.9)', (c) => {
  let log: jest.SpyInstance;
  const finished = () =>
    log.mock.calls
      .map((args) => args[0] as Record<string, unknown>)
      .filter((entry) => entry?.event === 'job.finished');
  /** `async` para o throw síncrono do esqueleto virar rejeição. */
  const handle = async (job: { handle(): Promise<void> }) => job.handle();

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it('chama o serviço uma vez com clock.now()', async () => {
    const run = jest.fn().mockResolvedValue(c.result);
    await handle(c.build(run));
    expect(run.mock.calls).toEqual([[now]]);
  });

  it('loga job.finished só com job, durationMs e contagens', async () => {
    await handle(c.build(jest.fn().mockResolvedValue(c.result)));
    expect(finished()).toEqual([
      {
        event: 'job.finished',
        job: c.name,
        durationMs: expect.any(Number) as number,
        ...c.result,
      },
    ]);
  });

  it('o último run do /ops/status vem do Clock, não do relógio do sistema', async () => {
    await handle(c.build(jest.fn().mockResolvedValue(c.result)));
    expect(lastJobRuns().filter((r) => r.job === c.name)).toEqual([
      { job: c.name, finishedAt: now.toISOString() },
    ]);
  });

  it('execução sobreposta não chama o serviço de novo; depois de terminar, chama', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const run = jest.fn().mockImplementation(async () => {
      await gate;
      return c.result;
    });
    const job = c.build(run);
    const first = handle(job);
    first.catch(() => {});
    try {
      await handle(job);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      release();
    }
    await first;
    await handle(job);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('depois de uma falha do serviço a flag é solta e a próxima execução roda', async () => {
    const run = jest
      .fn()
      .mockRejectedValueOnce(new Error('banco fora'))
      .mockResolvedValue(c.result);
    const job = c.build(run);
    // Propagar ou engolir a falha é decisão do implementador.
    await handle(job).catch(() => {});
    await handle(job);
    expect(run).toHaveBeenCalledTimes(2);
    expect(finished()).toHaveLength(1);
  });
});

describe('agenda dos jobs (arquitetura 2.9)', () => {
  const stubs = [
    ApprovalDeadlineJob,
    PurgeJob,
    { provide: ApprovalDeadlineSweeper, useValue: {} },
    { provide: AppointmentPurgeService, useValue: {} },
    { provide: CLOCK, useValue: new FixedClock(now) },
  ];

  it('[RN-70] purge: todo dia às 03:00 no fuso da clínica; approval-deadline: a cada 5 min', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: schedulerImports(undefined),
      providers: stubs,
    }).compile();
    await moduleRef.init();
    try {
      const jobs = moduleRef.get(SchedulerRegistry).getCronJobs();
      expect([...jobs.keys()].sort()).toEqual(['approval-deadline', 'purge']);
      const next = jobs.get('purge')!.nextDate().toJSDate();
      expect(next).toEqual(
        instantAt(localDateOf(next, CLINIC_TIME_ZONE), 180, CLINIC_TIME_ZONE),
      );
      const [first, second] = jobs.get('approval-deadline')!.nextDates(2);
      expect(second.toJSDate().getTime() - first.toJSDate().getTime()).toBe(
        5 * 60_000,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('com SCHEDULER_ENABLED=false os jobs não registram cron', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: schedulerImports('false'),
      providers: stubs,
    }).compile();
    await moduleRef.init();
    try {
      expect(() => moduleRef.get(SchedulerRegistry)).toThrow();
    } finally {
      await moduleRef.close();
    }
  });
});
