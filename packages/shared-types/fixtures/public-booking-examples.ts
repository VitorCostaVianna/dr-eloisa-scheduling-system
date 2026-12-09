// Tabela única de exemplos do pedido público (arquitetura 2.6): roda contra o DTO (Jest, api) e
// contra `publicBookingFormSchema` (Vitest, web). Fora de `src/`: é dado de teste, não vai no build.
// Limites escritos em número de propósito: o teste não lê a constante que está conferindo.

export const VALID_PUBLIC_BOOKING: Record<string, unknown> = {
  idempotencyKey: '3f2b1c9a-8d4e-4f6a-9b2c-1a7e5d3c9f10',
  startAt: '2026-11-09T13:00:00.000Z',
  serviceId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  name: 'Maria Silva',
  phone: '(31) 98888-7777',
  email: 'maria@example.com',
  notes: 'Dor no siso.\nPrefiro de manhã.',
  captchaToken: 'test-pass',
  website: '',
};

export interface PublicBookingExample {
  title: string;
  /** Sobrescreve o pedido válido; `undefined` = campo ausente. */
  patch: Record<string, unknown>;
  valid: boolean;
  /** Regra que só a API confere (o Zod do form não importa libphonenumber, ADR 035). */
  apiOnly?: boolean;
  /**
   * Válido no form porque o Zod apara antes de enviar; o DTO recusa o texto cru (o web nunca
   * o manda assim).
   */
  formTrims?: boolean;
}

// 254 caracteres: parte local de 64 e rótulos de até 63.
const emailOfLength = (length: 254 | 255): string =>
  `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(length - 197)}.com`;

const ok = (title: string, patch: Record<string, unknown>): PublicBookingExample => ({
  title,
  patch,
  valid: true,
});
const bad = (title: string, patch: Record<string, unknown>): PublicBookingExample => ({
  title,
  patch,
  valid: false,
});

export const PUBLIC_BOOKING_EXAMPLES: PublicBookingExample[] = [
  ok('pedido completo', {}),
  ok('sem procedimento', { serviceId: undefined }),
  ok('sem observação', { notes: undefined }),
  ok('observação vazia', { notes: '' }),
  ok('início com offset', { startAt: '2026-11-09T10:00:00-03:00' }),
  ok('início sem segundos', { startAt: '2026-11-09T13:00Z' }),
  ok('nome com 2 caracteres', { name: 'Jo' }),
  ok('nome com 100 caracteres', { name: 'a'.repeat(100) }),
  ok('telefone só com dígitos', { phone: '31988887777' }),
  ok('e-mail com 254 caracteres', { email: emailOfLength(254) }),
  ok('observação com 500 caracteres', { notes: 'a'.repeat(500) }),
  ok('observação com CRLF', { notes: 'linha 1\r\nlinha 2' }),
  ok('captcha vazio passa a borda (a recusa é 422 CAPTCHA_FAILED)', { captchaToken: '' }),
  ok('captcha com 2048 caracteres', { captchaToken: 'a'.repeat(2048) }),
  ok('honeypot preenchido passa a borda (sucesso falso, CA-3.23)', {
    website: 'http://spam.example',
  }),

  ok('nome com espaços nas bordas', { name: '  Maria Silva  ' }),
  ok('nome com 100 caracteres entre espaços', { name: ` ${'a'.repeat(100)} ` }),
  ok('telefone com espaços nas bordas', { phone: '  (31) 98888-7777  ' }),
  {
    title: 'e-mail com espaços nas bordas',
    patch: { email: '  maria@example.com  ' },
    valid: true,
    formTrims: true,
  },

  bad('nome com 1 caractere entre espaços', { name: '  J  ' }),
  bad('nome só com espaços', { name: '     ' }),
  bad('e-mail só com espaços', { email: '   ' }),
  bad('sem chave de idempotência', { idempotencyKey: undefined }),
  bad('chave que não é UUID', { idempotencyKey: 'abc' }),
  bad('sem início', { startAt: undefined }),
  bad('início sem fuso', { startAt: '2026-11-09T10:00:00' }),
  bad('início só com data', { startAt: '2026-11-09' }),
  bad('início impossível', { startAt: '2026-13-40T10:00:00Z' }),
  bad('serviceId que não é UUID', { serviceId: 'limpeza' }),
  bad('serviceId nulo', { serviceId: null }),
  bad('sem nome', { name: undefined }),
  bad('nome com 1 caractere', { name: 'J' }),
  bad('nome com 101 caracteres', { name: 'a'.repeat(101) }),
  bad('nome com quebra de linha', { name: 'Maria\nSilva' }),
  bad('nome com NUL', { name: 'Maria\u0000Silva' }),
  bad('sem telefone', { phone: undefined }),
  bad('telefone vazio', { phone: '' }),
  { title: 'telefone que não é brasileiro válido', patch: { phone: '123' }, valid: false, apiOnly: true },
  bad('sem e-mail', { email: undefined }),
  bad('e-mail vazio', { email: '' }),
  bad('e-mail nulo', { email: null }),
  bad('e-mail sem domínio', { email: 'maria' }),
  bad('e-mail com CRLF', { email: 'maria@example.com\r\nBcc: x@example.com' }),
  bad('e-mail com 255 caracteres', { email: emailOfLength(255) }),
  bad('observação com 501 caracteres', { notes: 'a'.repeat(501) }),
  bad('observação com NUL', { notes: 'a\u0000b' }),
  bad('observação nula', { notes: null }),
  bad('sem captcha', { captchaToken: undefined }),
  bad('captcha com 2049 caracteres', { captchaToken: 'a'.repeat(2049) }),
  bad('sem o campo honeypot', { website: undefined }),
  bad('honeypot que não é texto', { website: 1 }),
];

export function publicBookingPayload(patch: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...VALID_PUBLIC_BOOKING, ...patch };
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined));
}
