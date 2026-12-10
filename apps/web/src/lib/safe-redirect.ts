// Guarda contra open-redirect: valida o `next` contra a origem da requisição após parsing,
// não apenas um prefixo de string bruta. WHATWG URL parsing normaliza backslashes e
// caracteres de controle ANTES de resolver — um valor como "/\evil.com" que passaria
// num check de prefixo bruto é normalizado pelo parser pra "/evil.com", resultando
// em redirecionamento pra um domínio diferente. A solução: tentar parsear como URL
// absoluta com a origem da requisição como base, verificar se a origem resolvida
// bate com a nossa, e então usar o caminho+query+hash da URL parseada (não a string bruta).
export function getSafeRedirectPath(value: string | null, requestUrl: string): string {
  if (!value) return '/dashboard';

  try {
    // Tentar parsear `value` como URL absoluta usando `requestUrl` como base.
    const parsed = new URL(value, requestUrl);
    // Extrair a origem da requisição do mesmo jeito.
    const requestOrigin = new URL(requestUrl).origin;

    // Se a origem parseada não bate com a origem da requisição, rejeitar.
    if (parsed.origin !== requestOrigin) {
      return '/dashboard';
    }

    // Se passou, usar pathname+search+hash (não a string bruta) pra garantir
    // que o que está sendo validado é exatamente o que está sendo redirecionado.
    const path = parsed.pathname + parsed.search + parsed.hash;

    // A origem bater não basta: "/.//evil.com" é da nossa origem, mas o caminho
    // normalizado é "//evil.com", que o navegador resolve como outro host.
    return /^\/(?![/\\])/.test(path) ? path : '/dashboard';
  } catch {
    // Se parsing falhar (URL malformada, etc), cair pro fallback.
    return '/dashboard';
  }
}
