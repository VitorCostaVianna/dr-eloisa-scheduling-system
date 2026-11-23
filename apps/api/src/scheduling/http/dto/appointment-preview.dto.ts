import { IsNumber, IsOptional, IsUUID } from 'class-validator';
import { IsIsoInstant } from '../../../common/validation/is-iso-instant';

export class AppointmentPreviewDto {
  @IsIsoInstant()
  startAt: string;

  // A regra 15/480 e a inteireza são do domínio (422).
  @IsNumber({ allowNaN: false, allowInfinity: false })
  durationMinutes: number;

  @IsOptional()
  @IsUUID()
  excludeAppointmentId?: string;
}
