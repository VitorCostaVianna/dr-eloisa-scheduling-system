// Backoff do envio (arquitetura §2.10).

// Espera depois da 1ª, 2ª, 3ª e 4ª falha; a 5ª desiste.
const BACKOFF_MINUTES = [1, 5, 15, 60];

export type RetryDecision =
  { status: 'PENDING'; nextAttemptAt: Date } | { status: 'FAILED' };

/** `attempts` = tentativas já feitas, contando a que acabou de falhar. */
export function afterFailure(attempts: number, now: Date): RetryDecision {
  if (attempts > BACKOFF_MINUTES.length) return { status: 'FAILED' };
  const delayMs = BACKOFF_MINUTES[attempts - 1] * 60_000;
  return {
    status: 'PENDING',
    nextAttemptAt: new Date(now.getTime() + delayMs),
  };
}
