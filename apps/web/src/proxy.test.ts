// @vitest-environment node
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from './proxy';

// Camada U (web). CA-4.1: o link do e-mail aberto sem sessão leva ao login guardando o destino.
const ORIGIN = 'http://localhost:3000';
const REQUEST_PATH = '/dashboard/pedidos/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function redirectOf(path: string, cookie?: string): URL {
  const request = new NextRequest(`${ORIGIN}${path}`, {
    headers: cookie ? { cookie } : {},
  });
  return new URL(proxy(request).headers.get('location') ?? 'about:blank');
}

describe('[CA-4.1] proxy do painel', () => {
  it.each([REQUEST_PATH, '/dashboard/agenda?semana=2026-11-09', '/dashboard'])(
    '[CA-4.1] sem sessão, %s vai para o login com o caminho em next',
    (path) => {
      const location = redirectOf(path);
      expect(location.origin).toBe(ORIGIN);
      expect(location.pathname).toBe('/login');
      expect([...location.searchParams]).toEqual([['next', path]]);
    },
  );

  it('[CA-4.1] só com refresh_token, o caminho segue para o refresh-and-continue', () => {
    const location = redirectOf(REQUEST_PATH, 'refresh_token=r');
    expect(location.pathname).toBe('/api/refresh-and-continue');
    expect(location.searchParams.get('next')).toBe(REQUEST_PATH);
  });
});
