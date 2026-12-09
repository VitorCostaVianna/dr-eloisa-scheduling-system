import {
  CONTROL_CHARS_EXCEPT_LINE_BREAKS_RE,
  CONTROL_CHARS_RE,
} from '@sistema-agendamento/shared-types';
import { registerDecorator, ValidationOptions } from 'class-validator';

function controlCharsDecorator(
  forbidden: RegExp,
  name: string,
  options?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name,
      target: target.constructor,
      propertyName: propertyKey as string,
      options: {
        message: '$property não pode conter caracteres de controle',
        ...options,
      },
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && !forbidden.test(value),
      },
    });
  };
}

export function NoControlChars(options?: ValidationOptions): PropertyDecorator {
  return controlCharsDecorator(CONTROL_CHARS_RE, 'noControlChars', options);
}

/** Para texto livre (observação): aceita quebra de linha, recusa os demais controles. */
export function NoControlCharsExceptLineBreaks(
  options?: ValidationOptions,
): PropertyDecorator {
  return controlCharsDecorator(
    CONTROL_CHARS_EXCEPT_LINE_BREAKS_RE,
    'noControlCharsExceptLineBreaks',
    options,
  );
}
