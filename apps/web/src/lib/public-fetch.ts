const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

/**
 * fetch para as rotas `/public/*` (arquitetura 3.3): URL = NEXT_PUBLIC_API_URL + `path`,
 * sempre com `credentials: 'omit'`, sem refresh nem redirect para o login. Vale no servidor
 * (página `/agendar`) e no browser (BookingWidget). Devolve a Response como veio.
 */
export function publicFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${API_URL}${path}`, { ...init, credentials: 'omit' });
}
