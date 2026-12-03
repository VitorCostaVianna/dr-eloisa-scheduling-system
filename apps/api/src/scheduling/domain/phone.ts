// Único importador de libphonenumber-js (ADR 035). País padrão BR.
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

/** E.164 '+55…' ou null se não for telefone brasileiro válido (RN-11). */
export function normalizeBrPhone(raw: string): string | null {
  const parsed = parsePhoneNumberFromString(raw, {
    defaultCountry: 'BR',
    extract: false,
  });
  // Número válido de outro país (ex.: +1…) não serve: o cadastro é só BR.
  if (!parsed || !parsed.isValid() || parsed.country !== 'BR') return null;
  return parsed.number;
}
