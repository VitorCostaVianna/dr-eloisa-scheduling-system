import type { CaptchaVerifier } from './captcha-verifier';

export const FAKE_CAPTCHA_PASS_TOKEN = 'test-pass';

/** Verificador dos testes, sem rede: só `FAKE_CAPTCHA_PASS_TOKEN` passa. */
export class FakeCaptchaVerifier implements CaptchaVerifier {
  /** Tokens recebidos, na ordem: o teste confere se o captcha chegou a ser consultado. */
  readonly tokens: string[] = [];

  verify(token: string): Promise<boolean> {
    this.tokens.push(token);
    return Promise.resolve(token === FAKE_CAPTCHA_PASS_TOKEN);
  }
}
