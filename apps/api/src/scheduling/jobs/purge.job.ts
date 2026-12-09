import { Inject, Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CLOCK, type Clock } from '../../common/time/clock';
import { CLINIC_TIME_ZONE } from '../../common/time/clinic-time';
import { AppointmentPurgeService } from '../application/appointment-purge.service';
import { JobRunner } from '../../common/scheduler/job-runner';

/** Diário às 03:00 da clínica (arquitetura §2.9). */
@Injectable()
export class PurgeJob {
  private readonly runner = new JobRunner('purge');

  constructor(
    private readonly purge: AppointmentPurgeService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Cron('0 3 * * *', { name: 'purge', timeZone: CLINIC_TIME_ZONE })
  handle(): Promise<void> {
    return this.runner.run(this.clock, (now) => this.purge.run(now));
  }
}
