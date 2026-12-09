import { ArrayMaxSize, ArrayMinSize, IsArray, IsUUID } from 'class-validator';
import {
  REJECT_BATCH_MAX,
  type RejectBatchRequest,
} from '@sistema-agendamento/shared-types';

export class RejectBatchDto implements RejectBatchRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(REJECT_BATCH_MAX)
  @IsUUID('4', { each: true })
  ids: string[];
}
