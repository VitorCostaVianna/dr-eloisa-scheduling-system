import { Inject, Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CLOCK, type Clock } from '../../common/time/clock';
import { ApprovalDeadlineSweeper } from '../application/approval-deadline.sweeper';
import { JobRunner } from '../../common/scheduler/job-runner';

/** A cada 5 min (arquitetura §2.9). Sem ScheduleModule, o @Cron não é registrado. */
@Injectable()
export class ApprovalDeadlineJob {
  private readonly runner = new JobRunner('approval-deadline');

  constructor(
    private readonly sweeper: ApprovalDeadlineSweeper,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Cron('*/5 * * * *', { name: 'approval-deadline' })
  handle(): Promise<void> {
    return this.runner.run(this.clock, (now) => this.sweeper.run(now));
  }
}
