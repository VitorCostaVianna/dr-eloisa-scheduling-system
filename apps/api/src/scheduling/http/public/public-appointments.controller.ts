import { Body, Controller, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { PublicBookingResponse } from '@sistema-agendamento/shared-types';
import { Public } from '../../../auth/decorators/public.decorator';
import { PublicBookingService } from '../../application/public-booking.service';
import { PublicBookingDto } from '../dto/public-booking.dto';

@Controller('public/appointments')
export class PublicAppointmentsController {
  constructor(private readonly booking: PublicBookingService) {}

  @Public()
  @Throttle({
    default: { limit: 2, ttl: 60_000 },
    hourly: { limit: 5, ttl: 3_600_000 },
  })
  @Post()
  create(@Body() body: PublicBookingDto): Promise<PublicBookingResponse> {
    return this.booking.create(body);
  }
}
