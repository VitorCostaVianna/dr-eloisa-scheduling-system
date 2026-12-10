import {
  IsBoolean,
  IsEmail,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { EMAIL_MAX, NOTES_MAX } from '@sistema-agendamento/shared-types';
import { IsIsoInstant } from '../../../common/validation/is-iso-instant';
import {
  NoControlChars,
  NoControlCharsExceptLineBreaks,
} from '../../../common/validation/no-control-chars';
import { IsBrPhone } from './is-br-phone.validator';
import { IsTrimmedName } from './is-trimmed-name.validator';

// Sem professionalId/status/source: forbidNonWhitelisted devolve 400. A regra de duração
// (15..480) é do domínio (422), não da borda. `notes` aceita quebra de linha (Decisão 3).
export class CreateAppointmentDto {
  @IsUUID('4')
  idempotencyKey: string;

  @IsIsoInstant()
  startAt: string;

  @IsOptional()
  @IsUUID()
  serviceId?: string;

  // Não é IsInt: 30.5 chega ao domínio e vira 422 INVALID_DURATION.
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  durationMinutes?: number;

  @IsString()
  @IsTrimmedName()
  @NoControlChars()
  name: string;

  @IsBrPhone()
  phone: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(EMAIL_MAX)
  @NoControlChars()
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(NOTES_MAX)
  @NoControlCharsExceptLineBreaks()
  notes?: string | null;

  @IsBoolean()
  notifyPatient: boolean;
}
