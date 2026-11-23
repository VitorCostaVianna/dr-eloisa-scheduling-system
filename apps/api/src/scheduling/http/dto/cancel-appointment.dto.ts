import { IsBoolean } from 'class-validator';

// Sem professionalId/status: forbidNonWhitelisted devolve 400.
export class CancelAppointmentDto {
  @IsBoolean()
  notifyPatient: boolean;
}
