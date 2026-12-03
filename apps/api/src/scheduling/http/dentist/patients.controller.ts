import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import type { PatientLookupResponse } from '@sistema-agendamento/shared-types';
import { PatientLookupService } from '../../application/patient-lookup.service';
import { PatientLookupDto } from '../dto/patient-lookup.dto';

// POST, não GET: o telefone não pode ir na URL (log, histórico, Referer).
@Controller('patients')
export class PatientsController {
  constructor(private readonly lookups: PatientLookupService) {}

  @Post('lookup')
  @HttpCode(200)
  lookup(@Body() dto: PatientLookupDto): Promise<PatientLookupResponse> {
    return this.lookups.lookup(dto.phone);
  }
}
