import { Inject, Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { JobRunner } from '../../common/scheduler/job-runner';
import { CLOCK, type Clock } from '../../common/time/clock';
import { NotificationDispatcherService } from '../application/notification-dispatcher.service';

/** A cada 1 min (arquitetura §2.9). */
@Injectable()
export class DispatchJob {
  private readonly runner = new JobRunner('notification-dispatch');

  constructor(
    private readonly dispatcher: NotificationDispatcherService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Cron('* * * * *', { name: 'notification-dispatch' })
  handle(): Promise<void> {
    return this.runner.run(this.clock, (now) => this.dispatcher.run(now));
  }
}
