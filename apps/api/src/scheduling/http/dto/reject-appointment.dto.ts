import { IsString, MaxLength, ValidateIf } from 'class-validator';
import {
  REJECTION_MESSAGE_MAX,
  type RejectRequest,
} from '@sistema-agendamento/shared-types';
import { IsIsoInstant } from '../../../common/validation/is-iso-instant';
import { NoControlCharsExceptLineBreaks } from '../../../common/validation/no-control-chars';

// Os dois são opcionais (RN-21). Sugestão no passado é do domínio (422 START_IN_PAST).
export class RejectAppointmentDto implements RejectRequest {
  @ValidateIf((o: RejectAppointmentDto) => o.rejectionMessage !== undefined)
  @IsString()
  @MaxLength(REJECTION_MESSAGE_MAX)
  @NoControlCharsExceptLineBreaks()
  rejectionMessage?: string;

  @ValidateIf((o: RejectAppointmentDto) => o.suggestedStartAt !== undefined)
  @IsIsoInstant()
  suggestedStartAt?: string;
}
