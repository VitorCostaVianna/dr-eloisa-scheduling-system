import { Injectable } from '@nestjs/common';
import type { OpsStatusResponse } from '@sistema-agendamento/shared-types';
import { lastJobRuns } from '../../common/scheduler/job-runner';
import { NotificationRepository } from '../infra/notification.repository';

/** Sinais de operação (arquitetura §11): só contagens e datas, sem dado pessoal. */
@Injectable()
export class OpsStatusService {
  constructor(private readonly notifications: NotificationRepository) {}

  async read(): Promise<OpsStatusResponse> {
    const [failedNotifications, oldestPendingAt] = await Promise.all([
      this.notifications.countFailed(),
      this.notifications.oldestPendingCreatedAt(),
    ]);
    return {
      failedNotifications,
      oldestPendingAt: oldestPendingAt?.toISOString() ?? null,
      jobs: lastJobRuns(),
    };
  }
}
