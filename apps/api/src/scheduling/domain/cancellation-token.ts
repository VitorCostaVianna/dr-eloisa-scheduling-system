// Spec 6.4: crypto.randomBytes(32) em base64url (43 chars).
import { randomBytes } from 'node:crypto';

export function generateCancellationToken(
  random: (n: number) => Buffer = randomBytes,
): string {
  return random(32).toString('base64url');
}
