// Porta do captcha (arquitetura §2.1): produção fala com a Cloudflare, os testes não.
export interface CaptchaVerifier {
  /** `false` para token recusado e para qualquer falha do provedor; nunca rejeita. */
  verify(token: string): Promise<boolean>;
}

export const CAPTCHA_VERIFIER = Symbol('CAPTCHA_VERIFIER');
