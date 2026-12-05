import { IsNumber, IsUUID, ValidateIf } from 'class-validator';
import type { ApproveRequest } from '@sistema-agendamento/shared-types';

// Sem startAt (RN-20: o início não muda) nem professionalId/status: forbidNonWhitelisted
// devolve 400. Campo omitido passa; `null` não.
export class ApproveAppointmentDto implements ApproveRequest {
  @ValidateIf((o: ApproveAppointmentDto) => o.serviceId !== undefined)
  @IsUUID()
  serviceId?: string;

  // Não é IsInt: a regra de duração é do domínio (422 INVALID_DURATION).
  @ValidateIf((o: ApproveAppointmentDto) => o.durationMinutes !== undefined)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  durationMinutes?: number;
}
