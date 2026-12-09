import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type {
  CancellationConfirmResponse,
  CancellationLookupResponse,
} from '@sistema-agendamento/shared-types';
import { Public } from '../../../auth/decorators/public.decorator';
import { PatientCancellationService } from '../../application/patient-cancellation.service';
import { CancellationTokenDto } from '../dto/cancellation-token.dto';

@Controller('public/cancellation')
export class PublicCancellationController {
  constructor(private readonly cancellation: PatientCancellationService) {}

  // POST e não GET: o token não pode ir na URL, e abrir o link não cancela (RN-51).
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('lookup')
  lookup(
    @Body() body: CancellationTokenDto,
  ): Promise<CancellationLookupResponse> {
    return this.cancellation.lookup(body.token);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('confirm')
  confirm(
    @Body() body: CancellationTokenDto,
  ): Promise<CancellationConfirmResponse> {
    return this.cancellation.confirm(body.token);
  }
}
