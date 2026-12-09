import { ISO_INSTANT_RE } from '@sistema-agendamento/shared-types';
import { registerDecorator, ValidationOptions } from 'class-validator';

export function IsIsoInstant(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name: 'isIsoInstant',
      target: target.constructor,
      propertyName: propertyKey as string,
      options: {
        message:
          '$property deve ser um instante ISO 8601 com fuso (Z ou offset)',
        ...options,
      },
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' &&
          ISO_INSTANT_RE.test(value) &&
          !Number.isNaN(Date.parse(value)),
      },
    });
  };
}
