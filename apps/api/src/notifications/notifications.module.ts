import { Module } from '@nestjs/common';
import { SchedulingModule } from '../scheduling/scheduling.module';
import { AppointmentEventsListener } from './application/appointment-events.listener';
import { NotificationDispatcherService } from './application/notification-dispatcher.service';
import { OpsStatusService } from './application/ops-status.service';
import { ReminderPlannerService } from './application/reminder-planner.service';
import {
  EMAIL_CONFIG,
  loadEmailConfig,
  type EmailConfig,
} from './infra/email-config';
import { EMAIL_SENDER, type EmailSender } from './infra/email-sender';
import { FakeEmailSender } from './infra/fake.email-sender';
import { MailpitEmailSender } from './infra/mailpit.email-sender';
import { NotificationRepository } from './infra/notification.repository';
import { ProviderEmailSender } from './infra/provider.email-sender';
import { OpsStatusController } from './http/ops-status.controller';
import { DispatchJob } from './jobs/dispatch.job';
import { ReminderJob } from './jobs/reminder.job';

function createEmailSender(config: EmailConfig): EmailSender {
  switch (config.sender) {
    case 'provider':
      return new ProviderEmailSender({
        apiKey: config.apiKey,
        from: config.from,
      });
    case 'mailpit':
      return new MailpitEmailSender({
        baseUrl: config.mailpitUrl,
        from: config.from,
      });
    case 'fake':
      return new FakeEmailSender();
  }
}

@Module({
  imports: [SchedulingModule],
  controllers: [OpsStatusController],
  providers: [
    // Lida no boot em todo ambiente: configuração inválida derruba a app.
    { provide: EMAIL_CONFIG, useFactory: () => loadEmailConfig(process.env) },
    {
      provide: EMAIL_SENDER,
      useFactory: createEmailSender,
      inject: [EMAIL_CONFIG],
    },
    NotificationRepository,
    AppointmentEventsListener,
    NotificationDispatcherService,
    ReminderPlannerService,
    OpsStatusService,
    DispatchJob,
    ReminderJob,
  ],
})
export class NotificationsModule {}
