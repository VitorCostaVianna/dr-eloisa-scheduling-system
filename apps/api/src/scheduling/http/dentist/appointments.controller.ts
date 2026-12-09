import {
  Body,
  Controller,
  Get,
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
  PendingAppointmentDto,
  PendingCountResponse,
  RejectBatchResponse,
} from '@sistema-agendamento/shared-types';
import { AppointmentPreviewService } from '../../application/appointment-preview.service';
import { DirectBookingService } from '../../application/direct-booking.service';
import { ProfessionalContextService } from '../../application/professional-context.service';
import { DomainError } from '../../../common/errors/domain-error';
import { EditAppointmentContactService } from '../../application/edit-appointment-contact.service';
import { EditContactDto } from '../dto/edit-contact.dto';
import { RescheduleAppointmentService } from '../../application/reschedule-appointment.service';
import { RescheduleAppointmentDto } from '../dto/reschedule-appointment.dto';
import { CancelAppointmentService } from '../../application/cancel-appointment.service';
import { MarkAppointmentOutcomeService } from '../../application/mark-appointment-outcome.service';
import { AppointmentDetailService } from '../../application/appointment-detail.service';
import { CancelAppointmentDto } from '../dto/cancel-appointment.dto';
import { AppointmentPreviewDto } from '../dto/appointment-preview.dto';
import { CreateAppointmentDto } from '../dto/create-appointment.dto';
import { toAppointmentDto } from '../presenters/appointment.presenter';
import { ApproveAppointmentService } from '../../application/approve-appointment.service';
import { PendingAppointmentsService } from '../../application/pending-appointments.service';
import { RejectAppointmentService } from '../../application/reject-appointment.service';
import { ApproveAppointmentDto } from '../dto/approve-appointment.dto';
import { RejectAppointmentDto } from '../dto/reject-appointment.dto';
import { RejectBatchDto } from '../dto/reject-batch.dto';
import { toPendingAppointmentDto } from '../presenters/pending-appointment.presenter';

@Controller('appointments')
export class AppointmentsController {
  constructor(
    private readonly booking: DirectBookingService,
    private readonly rescheduling: RescheduleAppointmentService,
    private readonly contactEditing: EditAppointmentContactService,
    private readonly cancelling: CancelAppointmentService,
    private readonly outcomes: MarkAppointmentOutcomeService,
    private readonly details: AppointmentDetailService,
    private readonly previews: AppointmentPreviewService,
    private readonly context: ProfessionalContextService,
    private readonly pendings: PendingAppointmentsService,
    private readonly approving: ApproveAppointmentService,
    private readonly rejecting: RejectAppointmentService,
  ) {}

  // Antes de `@Get(':id')`: a ordem de declaração é a ordem de casamento das rotas.
  @Get('pending')
  async pending(@Req() req: Request): Promise<PendingAppointmentDto[]> {
    const view = await this.pendings.list(
      await this.context.forUser(req.user!.sub),
    );
    return view.items.map(toPendingAppointmentDto);
  }

  @Get('pending/count')
  async pendingCount(@Req() req: Request): Promise<PendingCountResponse> {
    return {
      count: await this.pendings.count(
        await this.context.forUser(req.user!.sub),
      ),
    };
  }

  @Post('reject-batch')
  @HttpCode(200)
  async rejectBatch(
    @Req() req: Request,
    @Body() dto: RejectBatchDto,
  ): Promise<RejectBatchResponse> {
    return this.rejecting.rejectBatch(
      await this.context.forUser(req.user!.sub),
      dto.ids,
    );
  }

  @Post(':id/approve')
  @HttpCode(200)
  async approve(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveAppointmentDto,
  ): Promise<AppointmentDto> {
    const view = await this.approving.approve(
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

  @Post(':id/reject')
  @HttpCode(200)
  async reject(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectAppointmentDto,
  ): Promise<AppointmentDto> {
    const view = await this.rejecting.reject(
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

  @Patch(':id/contact')
  @HttpCode(200)
  async editContact(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditContactDto,
  ): Promise<AppointmentDto> {
    // Corpo sem nenhum dos três campos não edita nada: 400, não 200 vazio.
    if (
      dto.contactName === undefined &&
      dto.contactEmail === undefined &&
      dto.notes === undefined
    ) {
      throw new DomainError('VALIDATION_FAILED', {
        fields: ['contactName', 'contactEmail', 'notes'],
      });
    }
    const view = await this.contactEditing.editContact(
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

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelAppointmentDto,
  ): Promise<AppointmentDto> {
    const view = await this.cancelling.cancel(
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

  @Post(':id/complete')
  @HttpCode(200)
  async complete(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ): Promise<AppointmentDto> {
    assertEmptyBody(body);
    const view = await this.outcomes.complete(
      await this.context.forUser(req.user!.sub),
      id,
    );
    return toAppointmentDto(
      view.appointment,
      view.patient,
      view.procedureName,
      view.now,
    );
  }

  @Post(':id/no-show')
  @HttpCode(200)
  async noShow(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ): Promise<AppointmentDto> {
    assertEmptyBody(body);
    const view = await this.outcomes.noShow(
      await this.context.forUser(req.user!.sub),
      id,
    );
    return toAppointmentDto(
      view.appointment,
      view.patient,
      view.procedureName,
      view.now,
    );
  }

  @Get(':id')
  async detail(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AppointmentDto> {
    const view = await this.details.detail(
      await this.context.forUser(req.user!.sub),
      id,
    );
    return toAppointmentDto(
      view.appointment,
      view.patient,
      view.procedureName,
      view.now,
    );
  }
}

// Corpo vazio por contrato: `Record` não passa pelo ValidationPipe (sem metadata de DTO),
// então o "recuse campos extras" (professionalId/status) é checado aqui.
function assertEmptyBody(body: Record<string, unknown> | undefined): void {
  if (body && Object.keys(body).length > 0) {
    throw new DomainError('VALIDATION_FAILED', { fields: Object.keys(body) });
  }
}
