import { Module } from '@nestjs/common';
import { AvailabilityService } from './application/availability.service';
import { CalendarService } from './application/calendar.service';
import { CalendarController } from './http/dentist/calendar.controller';
import { PublicAvailabilityController } from './http/public/public-availability.controller';
import { AppointmentReadRepository } from './infra/appointment-read.repository';
import { HolidayOverridesService } from './application/holiday-overrides.service';
import { ProceduresService } from './application/procedures.service';
import { ProfessionalContextService } from './application/professional-context.service';
import { ScheduleConfigService } from './application/schedule-config.service';
import { BlocksController } from './http/dentist/blocks.controller';
import { HolidaysController } from './http/dentist/holidays.controller';
import { ProceduresController } from './http/dentist/procedures.controller';
import { WorkingHoursController } from './http/dentist/working-hours.controller';
import { ScheduleRepository } from './infra/schedule.repository';
import { PublicProceduresController } from './http/public/public-procedures.controller';
import { HolidayOverrideRepository } from './infra/holiday-override.repository';
import { ProcedureRepository } from './infra/procedure.repository';
import { AppointmentRepository } from './infra/appointment.repository';
import { PatientRepository } from './infra/patient.repository';
import { DirectBookingService } from './application/direct-booking.service';
import { AppointmentPreviewService } from './application/appointment-preview.service';
import { PatientLookupService } from './application/patient-lookup.service';
import { RescheduleAppointmentService } from './application/reschedule-appointment.service';
import { EditAppointmentContactService } from './application/edit-appointment-contact.service';
import { CancelAppointmentService } from './application/cancel-appointment.service';
import { MarkAppointmentOutcomeService } from './application/mark-appointment-outcome.service';
import { AppointmentDetailService } from './application/appointment-detail.service';
import { AppointmentsController } from './http/dentist/appointments.controller';
import { PatientsController } from './http/dentist/patients.controller';
import { PublicBookingService } from './application/public-booking.service';
import { PublicAppointmentsController } from './http/public/public-appointments.controller';
import { CAPTCHA_VERIFIER } from './infra/captcha/captcha-verifier';
import { TurnstileVerifier } from './infra/captcha/turnstile-verifier';
import { PendingAppointmentsService } from './application/pending-appointments.service';
import { ApproveAppointmentService } from './application/approve-appointment.service';
import { RejectAppointmentService } from './application/reject-appointment.service';
import { UpdatePatientService } from './application/update-patient.service';
import { PatientCancellationService } from './application/patient-cancellation.service';
import { PublicCancellationController } from './http/public/public-cancellation.controller';
import { ApprovalDeadlineSweeper } from './application/approval-deadline.sweeper';
import { AppointmentPurgeService } from './application/appointment-purge.service';
import { ApprovalDeadlineJob } from './jobs/approval-deadline.job';
import { PurgeJob } from './jobs/purge.job';
import { APPOINTMENT_READER } from './contracts/appointment-reader';
import { PrismaAppointmentReader } from './infra/prisma-appointment-reader';

@Module({
  controllers: [
    ProceduresController,
    PublicProceduresController,
    WorkingHoursController,
    BlocksController,
    HolidaysController,
    PublicAvailabilityController,
    CalendarController,
    AppointmentsController,
    PatientsController,
    PublicAppointmentsController,
    PublicCancellationController,
  ],
  providers: [
    ProfessionalContextService,
    ProcedureRepository,
    ProceduresService,
    ScheduleRepository,
    ScheduleConfigService,
    HolidayOverrideRepository,
    HolidayOverridesService,
    AppointmentReadRepository,
    AppointmentRepository,
    PatientRepository,
    AvailabilityService,
    CalendarService,
    DirectBookingService,
    AppointmentPreviewService,
    PatientLookupService,
    RescheduleAppointmentService,
    EditAppointmentContactService,
    CancelAppointmentService,
    MarkAppointmentOutcomeService,
    AppointmentDetailService,
    PublicBookingService,
    PendingAppointmentsService,
    ApproveAppointmentService,
    RejectAppointmentService,
    UpdatePatientService,
    PatientCancellationService,
    ApprovalDeadlineSweeper,
    AppointmentPurgeService,
    ApprovalDeadlineJob,
    PurgeJob,
    { provide: APPOINTMENT_READER, useClass: PrismaAppointmentReader },
    {
      provide: CAPTCHA_VERIFIER,
      // `trim`: um `\r` de .env editado no Windows recusaria todo pedido.
      useFactory: () =>
        new TurnstileVerifier(process.env.TURNSTILE_SECRET_KEY?.trim() ?? ''),
    },
  ],
  exports: [ProfessionalContextService, APPOINTMENT_READER],
})
export class SchedulingModule {}
