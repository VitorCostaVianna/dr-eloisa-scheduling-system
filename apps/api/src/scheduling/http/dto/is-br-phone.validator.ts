import { registerDecorator, ValidationOptions } from 'class-validator';
import { normalizeBrPhone } from '../../domain/phone';

// Borda: só confere que é telefone BR válido (RN-11). A normalização para E.164 é do caso de uso.
export function IsBrPhone(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name: 'isBrPhone',
      target: target.constructor,
      propertyName: propertyKey as string,
      options: {
        message: '$property deve ser um telefone brasileiro válido',
        ...options,
      },
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && normalizeBrPhone(value) !== null,
      },
    });
  };
}
