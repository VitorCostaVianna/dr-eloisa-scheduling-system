import { IsEmail, IsString, MaxLength, ValidateIf } from 'class-validator';
import {
  EMAIL_MAX,
  type UpdatePatientRequest,
} from '@sistema-agendamento/shared-types';
import { NoControlChars } from '../../../common/validation/no-control-chars';
import { IsTrimmedName } from './is-trimmed-name.validator';

// Sem phone: ele identifica o Patient (RN-15); forbidNonWhitelisted devolve 400.
export class UpdatePatientDto implements UpdatePatientRequest {
  @ValidateIf((o: UpdatePatientDto) => o.name !== undefined)
  @IsString()
  @IsTrimmedName()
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
