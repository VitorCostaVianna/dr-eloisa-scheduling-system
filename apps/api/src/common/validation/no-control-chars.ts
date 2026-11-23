import { registerDecorator, ValidationOptions } from 'class-validator';

/* eslint-disable no-control-regex */
// Rejeita caracteres de controle (inclui quebra de linha e NUL) em campos de linha única.
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/;
// Campos de texto livre: \n e \r (CRLF) passam; NUL, BEL, ESC etc. continuam recusados.
const CONTROL_CHARS_EXCEPT_LINE_BREAKS =
  /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
/* eslint-enable no-control-regex */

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
  return controlCharsDecorator(CONTROL_CHARS, 'noControlChars', options);
}

/** Para texto livre (observação): aceita quebra de linha, recusa os demais controles. */
export function NoControlCharsExceptLineBreaks(
  options?: ValidationOptions,
): PropertyDecorator {
  return controlCharsDecorator(
    CONTROL_CHARS_EXCEPT_LINE_BREAKS,
    'noControlCharsExceptLineBreaks',
    options,
  );
}
