import {
  IsEmail,
  IsString,
  IsUUID,
  length,
  MaxLength,
  ValidateBy,
  ValidateIf,
} from 'class-validator';
import {
  CAPTCHA_TOKEN_MAX,
  EMAIL_MAX,
  NAME_MAX,
  NAME_MIN,
  NOTES_MAX,
  type PublicBookingRequest,
} from '@sistema-agendamento/shared-types';
import { IsIsoInstant } from '../../../common/validation/is-iso-instant';
import {
  NoControlChars,
  NoControlCharsExceptLineBreaks,
} from '../../../common/validation/no-control-chars';
import { normalizeName } from '../../domain/contact-edit';
import { IsBrPhone } from './is-br-phone.validator';

// Sem professionalId/status/source/durationMinutes: forbidNonWhitelisted devolve 400 (a
// duração vem do procedimento, RN-14). Campo opcional omitido passa; `null` não.
export class PublicBookingDto implements PublicBookingRequest {
  @IsUUID('4')
  idempotencyKey: string;

  @IsIsoInstant()
  startAt: string;

  @ValidateIf((o: PublicBookingDto) => o.serviceId !== undefined)
  @IsUUID()
  serviceId?: string;

  // RN-11: o limite vale após o trim. Só mede; quem normaliza é o caso de uso (ADR 030).
  @IsString()
  @ValidateBy({
    name: 'trimmedLength',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' &&
        length(normalizeName(value), NAME_MIN, NAME_MAX),
    },
  })
  @NoControlChars()
  name: string;

  @IsBrPhone()
  phone: string;

  @IsEmail()
  @MaxLength(EMAIL_MAX)
  @NoControlChars()
  email: string;

  @ValidateIf((o: PublicBookingDto) => o.notes !== undefined)
  @IsString()
  @MaxLength(NOTES_MAX)
  @NoControlCharsExceptLineBreaks()
  notes?: string;

  // Vazio passa: a recusa do captcha é 422 CAPTCHA_FAILED, depois da chave (RN-17).
  @IsString()
  @MaxLength(CAPTCHA_TOKEN_MAX)
  captchaToken: string;

  // Honeypot: preenchido precisa passar da borda para receber o sucesso falso (CA-3.23).
  @IsString()
  @MaxLength(256)
  website: string;
}
