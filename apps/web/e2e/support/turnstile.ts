import type { Page } from '@playwright/test';

/** Token fictício documentado pela Cloudflare para as chaves de teste. */
export const DUMMY_CAPTCHA_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

// Substitui o script do Turnstile: o navegador não fala com a Cloudflare e o token sai na hora
// (e de novo a cada reset). A API do e2e ainda confere o token com o secret de teste.
const FAKE_SCRIPT = `
(() => {
  const widgets = new Map();
  let next = 0;
  const issue = (id) => setTimeout(() => widgets.get(id)?.callback('${DUMMY_CAPTCHA_TOKEN}'), 0);
  window.turnstile = {
    render(_container, options) { const id = 'fake-' + (next += 1); widgets.set(id, options); issue(id); return id; },
    reset(id) { issue(id); },
    remove(id) { widgets.delete(id); },
  };
})();
`;

/** Chamar antes do `page.goto('/agendar')`. */
export async function fakeTurnstile(page: Page): Promise<void> {
  await page.route('https://challenges.cloudflare.com/turnstile/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: FAKE_SCRIPT }),
  );
}
