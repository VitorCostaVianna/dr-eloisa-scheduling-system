import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import type {
  PatientLookupResponse,
  PatientSummaryDto,
} from '@sistema-agendamento/shared-types';
import { DomainError } from '../../../common/errors/domain-error';
import { UpdatePatientService } from '../../application/update-patient.service';
import { UpdatePatientDto } from '../dto/update-patient.dto';
import { PatientLookupService } from '../../application/patient-lookup.service';
import { PatientLookupDto } from '../dto/patient-lookup.dto';

// POST, não GET: o telefone não pode ir na URL (log, histórico, Referer).
@Controller('patients')
export class PatientsController {
  constructor(
    private readonly lookups: PatientLookupService,
    private readonly updates: UpdatePatientService,
  ) {}

  @Post('lookup')
  @HttpCode(200)
  lookup(@Body() dto: PatientLookupDto): Promise<PatientLookupResponse> {
    return this.lookups.lookup(dto.phone);
  }

  @Patch(':id')
  @HttpCode(200)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePatientDto,
  ): Promise<PatientSummaryDto> {
    // Corpo sem nenhum dos dois campos não edita nada: 400, não 200 vazio.
    if (dto.name === undefined && dto.email === undefined) {
      throw new DomainError('VALIDATION_FAILED', { fields: ['name', 'email'] });
    }
    return this.updates.update(id, dto);
  }
}
