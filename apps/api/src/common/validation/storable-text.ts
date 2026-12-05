// Byte nulo e surrogate UTF-16 solto (\p{Cs} com a flag u não casa pares): o JSON.parse
// aceita os dois e o Postgres/Prisma recusam, o que viraria 500.
const LONE_SURROGATE_RE = /\p{Cs}/u;

export function isStorableText(text: string): boolean {
  return !text.includes('\u0000') && !LONE_SURROGATE_RE.test(text);
}
