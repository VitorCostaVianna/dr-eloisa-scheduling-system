import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type {
  AppointmentDto,
  AppointmentPreviewResponse,
} from '@sistema-agendamento/shared-types';
import { AppointmentPreviewService } from '../../application/appointment-preview.service';
import { DirectBookingService } from '../../application/direct-booking.service';
import { ProfessionalContextService } from '../../application/professional-context.service';
import { RescheduleAppointmentService } from '../../application/reschedule-appointment.service';
import { RescheduleAppointmentDto } from '../dto/reschedule-appointment.dto';
import { AppointmentPreviewDto } from '../dto/appointment-preview.dto';
import { CreateAppointmentDto } from '../dto/create-appointment.dto';
import { toAppointmentDto } from '../presenters/appointment.presenter';

@Controller('appointments')
export class AppointmentsController {
  constructor(
    private readonly booking: DirectBookingService,
    private readonly rescheduling: RescheduleAppointmentService,
    private readonly previews: AppointmentPreviewService,
    private readonly context: ProfessionalContextService,
  ) {}

  @Post('preview')
  @HttpCode(200)
  async preview(
    @Req() req: Request,
    @Body() dto: AppointmentPreviewDto,
  ): Promise<AppointmentPreviewResponse> {
    return this.previews.preview(
      await this.context.forUser(req.user!.sub),
      dto,
    );
  }

  // 201 também na repetição idempotente (CA-2.16): mesma resposta.
  @Post()
  async create(
    @Req() req: Request,
    @Body() dto: CreateAppointmentDto,
  ): Promise<AppointmentDto> {
    const view = await this.booking.create(
      await this.context.forUser(req.user!.sub),
      dto,
    );
    return toAppointmentDto(
      view.appointment,
      view.patient,
      view.procedureName,
      view.now,
    );
  }

  @Patch(':id/schedule')
  @HttpCode(200)
  async reschedule(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RescheduleAppointmentDto,
  ): Promise<AppointmentDto> {
    const view = await this.rescheduling.reschedule(
      await this.context.forUser(req.user!.sub),
      id,
      dto,
    );
    return toAppointmentDto(
      view.appointment,
      view.patient,
      view.procedureName,
      view.now,
    );
  }
}
