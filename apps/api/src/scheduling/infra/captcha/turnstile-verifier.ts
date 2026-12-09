import { Logger } from '@nestjs/common';
import type { CaptchaVerifier } from './captcha-verifier';

const SITEVERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** Cobre a conexão, os cabeçalhos e a leitura do corpo. */
const TIMEOUT_MS = 5_000;

/** Cloudflare Turnstile (`siteverify`, timeout 5 s). */
export class TurnstileVerifier implements CaptchaVerifier {
  private readonly logger = new Logger(TurnstileVerifier.name);

  constructor(private readonly secretKey: string) {}

  async verify(token: string): Promise<boolean> {
    try {
      const res = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        body: new URLSearchParams({ secret: this.secretKey, response: token }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) return this.unavailable(`http_${res.status}`);
      const body = (await res.json()) as { success?: unknown } | null;
      return body?.success === true;
    } catch (err) {
      return this.unavailable(err instanceof Error ? err.name : 'unknown');
    }
  }

  /** Fail-closed. Só o status ou o nome do erro: token e segredo ficam fora do log. */
  private unavailable(reason: string): false {
    this.logger.warn({ event: 'captcha.verify_unavailable', reason });
    return false;
  }
}
