import { Inject, Injectable } from '@nestjs/common';
import type {
  AppointmentPreviewRequest,
  AppointmentPreviewResponse,
} from '@sistema-agendamento/shared-types';
import { CLOCK, type Clock } from '../../common/time/clock';
import {
  CLINIC_TIME_ZONE,
  eachLocalDate,
  localDateOf,
} from '../../common/time/clinic-time';
import { PrismaService } from '../../prisma/prisma.service';
import {
  assertNewStartNotInPast,
  validateManualDuration,
} from '../domain/appointment-rules';
import { holidaysForDates } from '../domain/holidays';
import { addMinutes } from '../domain/intervals';
import { manualSlotWarnings } from '../domain/manual-slot-warnings';
import { AppointmentRepository } from '../infra/appointment.repository';
import { HolidayOverrideRepository } from '../infra/holiday-override.repository';
import { ScheduleRepository } from '../infra/schedule.repository';

@Injectable()
export class AppointmentPreviewService {
  constructor(
    private readonly schedule: ScheduleRepository,
    private readonly overrides: HolidayOverrideRepository,
    private readonly appointments: AppointmentRepository,
    private readonly prisma: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Sem escrita e sem lock: é só informação para a tela (RN-34, RN-33). */
  async preview(
    professionalId: string,
    req: AppointmentPreviewRequest,
  ): Promise<AppointmentPreviewResponse> {
    validateManualDuration(req.durationMinutes);
    const start = new Date(req.startAt);
    assertNewStartNotInPast(start, this.clock.now());
    const end = addMinutes(start, req.durationMinutes);

    // O dia do início decide feriado; o intervalo pode cruzar a meia-noite.
    const dates = eachLocalDate(
      localDateOf(start, CLINIC_TIME_ZONE),
      localDateOf(end, CLINIC_TIME_ZONE),
    );
    const [weeklyHours, blocks, overrideRows, conflicts] = await Promise.all([
      this.schedule.findWorkingHours(professionalId),
      this.schedule.findBlocksIntersecting(professionalId, start, end),
      this.overrides.findInRange(
        professionalId,
        dates[0],
        dates[dates.length - 1],
      ),
      this.appointments.findOccupyingIn(
        this.prisma,
        professionalId,
        start,
        end,
        req.excludeAppointmentId,
      ),
    ]);

    const warnings = manualSlotWarnings({
      interval: { start, end },
      weeklyHours,
      blocks: blocks.map((b) => ({
        id: b.id,
        start: b.startAt,
        end: b.endAt,
        reason: b.reason,
      })),
      holidays: holidaysForDates(dates),
      overrides: new Set(overrideRows.map((o) => o.date)),
      timeZone: CLINIC_TIME_ZONE,
    });

    return {
      startAt: start.toISOString(),
      endAt: end.toISOString(),
      warnings: warnings.map((w) =>
        w.kind === 'IN_BLOCK'
          ? {
              kind: w.kind,
              blockId: w.blockId,
              reason: w.reason,
              startAt: w.startAt.toISOString(),
              endAt: w.endAt.toISOString(),
            }
          : w,
      ),
      conflicts: conflicts.map((c) => ({
        id: c.id,
        startAt: c.startAt.toISOString(),
        endAt: c.endAt.toISOString(),
        patientName: c.contactName,
        status: c.status,
      })),
    };
  }
}
