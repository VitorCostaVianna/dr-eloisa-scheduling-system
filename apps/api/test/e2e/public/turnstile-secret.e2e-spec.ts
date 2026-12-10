import { Test } from '@nestjs/testing';
import { AppModule } from '../../../src/app.module';
import {
  CAPTCHA_VERIFIER,
  type CaptchaVerifier,
} from '../../../src/scheduling/infra/captcha/captcha-verifier';

// m5 da revisão final: o boot apara o segredo na checagem, mas o verificador usava o cru
// (um `\r` de .env editado no Windows recusava todo pedido). `fetch` falso: sem rede.
describe('Segredo do Turnstile vindo do ambiente (e2e)', () => {
  const original = process.env.TURNSTILE_SECRET_KEY;

  afterEach(() => {
    jest.restoreAllMocks();
    if (original === undefined) delete process.env.TURNSTILE_SECRET_KEY;
    else process.env.TURNSTILE_SECRET_KEY = original;
  });

  it('[RN-17] espaço e quebra de linha nas pontas não vão para a Cloudflare', async () => {
    process.env.TURNSTILE_SECRET_KEY = '  segredo-de-teste \r\n';
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{"success":true}', { status: 200 }));
    // Sem createTestApp: ele troca o CAPTCHA_VERIFIER pelo falso.
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    try {
      await moduleRef.get<CaptchaVerifier>(CAPTCHA_VERIFIER).verify('token');
      const sent = fetchSpy.mock.calls[0][1]?.body as URLSearchParams;
      expect(sent.get('secret')).toBe('segredo-de-teste');
    } finally {
      await moduleRef.close();
    }
  });
});
