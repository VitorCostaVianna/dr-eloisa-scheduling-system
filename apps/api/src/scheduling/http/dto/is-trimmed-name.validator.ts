import { length, ValidateBy } from 'class-validator';
import { NAME_MAX, NAME_MIN } from '@sistema-agendamento/shared-types';
import { normalizeName } from '../../domain/contact-edit';

// RN-11: o limite vale após o trim. Só mede; quem normaliza é o caso de uso (ADR 030).
export function IsTrimmedName(): PropertyDecorator {
  return ValidateBy({
    name: 'trimmedLength',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' &&
        length(normalizeName(value), NAME_MIN, NAME_MAX),
    },
  });
}
