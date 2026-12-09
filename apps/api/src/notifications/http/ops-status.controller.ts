import { Controller, Get } from '@nestjs/common';
import type { OpsStatusResponse } from '@sistema-agendamento/shared-types';
import { OpsStatusService } from '../application/ops-status.service';

@Controller('ops')
export class OpsStatusController {
  constructor(private readonly opsStatus: OpsStatusService) {}

  @Get('status')
  status(): Promise<OpsStatusResponse> {
    return this.opsStatus.read();
  }
}
