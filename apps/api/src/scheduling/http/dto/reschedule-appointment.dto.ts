import { IsBoolean, IsNumber, IsOptional, IsUUID } from 'class-validator';
import { IsIsoInstant } from '../../../common/validation/is-iso-instant';

// Sem professionalId/status: forbidNonWhitelisted devolve 400. A regra de duração (15..480)
// é do domínio (422), não da borda.
export class RescheduleAppointmentDto {
  @IsIsoInstant()
  startAt: string;

  // Não é IsInt: 30.5 chega ao domínio e vira 422 INVALID_DURATION.
  @IsNumber({ allowNaN: false, allowInfinity: false })
  durationMinutes: number;

  // Omitido = mantém; null = sem procedimento (IsOptional ignora null e undefined).
  @IsOptional()
  @IsUUID()
  serviceId?: string | null;

  @IsBoolean()
  notifyPatient: boolean;
}
