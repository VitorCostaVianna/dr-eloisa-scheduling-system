import {
  IsEmail,
  IsString,
  Length,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  EMAIL_MAX,
  NAME_MAX,
  NAME_MIN,
  type UpdatePatientRequest,
} from '@sistema-agendamento/shared-types';
import { NoControlChars } from '../../../common/validation/no-control-chars';

// Sem phone: ele identifica o Patient (RN-15); forbidNonWhitelisted devolve 400.
export class UpdatePatientDto implements UpdatePatientRequest {
  // Após trim o caso de uso revalida.
  @ValidateIf((o: UpdatePatientDto) => o.name !== undefined)
  @IsString()
  @Length(NAME_MIN, NAME_MAX)
  @NoControlChars()
  name?: string;

  // null e '' removem o e-mail; omitido mantém.
  @ValidateIf(
    (o: UpdatePatientDto) =>
      o.email !== undefined && o.email !== null && o.email !== '',
  )
  @IsEmail()
  @MaxLength(EMAIL_MAX)
  @NoControlChars()
  email?: string | null;
}
