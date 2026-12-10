import { Inject, Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { JobRunner } from '../../common/scheduler/job-runner';
import { CLOCK, type Clock } from '../../common/time/clock';
import { ReminderPlannerService } from '../application/reminder-planner.service';

/** A cada 15 min (arquitetura §2.9). */
@Injectable()
export class ReminderJob {
  private readonly runner = new JobRunner('reminder-planner');

  constructor(
    private readonly planner: ReminderPlannerService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Cron('*/15 * * * *', { name: 'reminder-planner' })
  handle(): Promise<void> {
    return this.runner.run(this.clock, (now) => this.planner.run(now));
  }
}
