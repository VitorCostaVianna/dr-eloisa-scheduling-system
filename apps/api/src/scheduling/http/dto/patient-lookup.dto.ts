import { IsString } from 'class-validator';

// Telefone inválido é VALIDATION_FAILED {fields:['phone']} lançado pelo caso de uso.
export class PatientLookupDto {
  @IsString()
  phone: string;
}
