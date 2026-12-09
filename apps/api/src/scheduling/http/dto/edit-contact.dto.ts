import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { EMAIL_MAX, NOTES_MAX } from '@sistema-agendamento/shared-types';
import {
  NoControlChars,
  NoControlCharsExceptLineBreaks,
} from '../../../common/validation/no-control-chars';
import { IsTrimmedName } from './is-trimmed-name.validator';

// Sem phone/professionalId/status: forbidNonWhitelisted devolve 400 (RN-38: telefone não
// muda aqui). Corpo sem nenhum dos três campos é rejeitado no controller. `notes` aceita
// quebra de linha (Decisão 3).
export class EditContactDto {
  @ValidateIf((o: EditContactDto) => o.contactName !== undefined)
  @IsString()
  @IsTrimmedName()
  @NoControlChars()
  contactName?: string;

  // null e '' removem o e-mail: pulam IsEmail (que rejeita ''); omitido também pula.
  @ValidateIf(
    (o: EditContactDto) =>
      o.contactEmail !== undefined &&
      o.contactEmail !== null &&
      o.contactEmail !== '',
  )
  @IsEmail()
  @MaxLength(EMAIL_MAX)
  @NoControlChars()
  contactEmail?: string | null;

  // null remove; omitido mantém.
  @IsOptional()
  @IsString()
  @MaxLength(NOTES_MAX)
  @NoControlCharsExceptLineBreaks()
  notes?: string | null;
}
