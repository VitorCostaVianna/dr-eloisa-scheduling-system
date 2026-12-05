import { IsString, MaxLength, MinLength } from 'class-validator';
import {
  CANCELLATION_TOKEN_MAX,
  type CancellationTokenRequest,
} from '@sistema-agendamento/shared-types';
import { AllowsUnstorableText } from '../../../common/validation/storable-body.pipe';

// Sem validar formato: token malformado segue o caminho do inexistente (CA-3.20).
@AllowsUnstorableText()
export class CancellationTokenDto implements CancellationTokenRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(CANCELLATION_TOKEN_MAX)
  token: string;
}
