// RN-11, RN-15, RN-38.

export type TokenEffect = 'KEEP' | 'GENERATE' | 'ROTATE' | 'CLEAR';

export function normalizeName(raw: string): string {
  return raw.trim();
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  const email = raw?.trim().toLowerCase();
  return email ? email : null;
}

export function normalizeNotes(raw: string | null | undefined): string | null {
  // Quebra de linha é válida em notes; CRLF vira LF para o texto ser o mesmo em qualquer cliente.
  const notes = raw?.replace(/\r\n?/g, '\n').trim();
  return notes ? notes : null;
}

/** Compara e-mails já normalizados (RN-38). */
export function tokenEffect(
  oldEmail: string | null,
  newEmail: string | null,
): TokenEffect {
  if (oldEmail === newEmail) return 'KEEP';
  if (oldEmail === null) return 'GENERATE';
  if (newEmail === null) return 'CLEAR';
  return 'ROTATE';
}

// Acento, caixa e espaços repetidos não contam como divergência de nome.
function foldName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** RN-15: sinal "dados diferentes do cadastro". Só leitura. */
export function patientDiffers(
  contact: { name: string; email: string | null },
  patient: { name: string; email: string | null },
): { name: boolean; email: boolean } {
  return {
    name: foldName(contact.name) !== foldName(patient.name),
    // E-mail omitido no agendamento não é divergência.
    // Vazio ou só espaços equivale a omitido.
    email:
      normalizeEmail(contact.email) !== null &&
      normalizeEmail(contact.email) !== normalizeEmail(patient.email),
  };
}
