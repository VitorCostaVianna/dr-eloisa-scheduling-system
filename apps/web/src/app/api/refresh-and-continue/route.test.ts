// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

// Camada U (web). CA-4.1: com a sessão vencida, o destino do link sobrevive até o login.
const ORIGIN = 'http://localhost:3000';
const REQUEST_PATH = '/dashboard/pedidos/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

async function redirectFor(next: string, status: number): Promise<URL> {
  fetchMock.mockResolvedValue(new Response(null, { status }));
  const url = new URL('/api/refresh-and-continue', ORIGIN);
  url.searchParams.set('next', next);
  const response = await GET(new NextRequest(url, { headers: { cookie: 'refresh_token=r' } }));
  return new URL(response.headers.get('location') ?? 'about:blank');
}

describe('[CA-4.1] refresh-and-continue', () => {
  it('[CA-4.1] refresh aceito: segue para o pedido', async () => {
    const location = await redirectFor(REQUEST_PATH, 201);
    expect(location.href).toBe(`${ORIGIN}${REQUEST_PATH}`);
  });

  it('[CA-4.1] refresh recusado: vai para o login preservando next', async () => {
    const location = await redirectFor(REQUEST_PATH, 401);
    expect(location.origin).toBe(ORIGIN);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('next')).toBe(REQUEST_PATH);
  });

  const ATTACKS = ['https://evil.com', '//evil.com', '/\\evil.com', '/.//evil.com', '/..//evil.com'];

  it.each(ATTACKS)('[CA-4.1] refresh aceito com next=%j não sai do site', async (next) => {
    expect((await redirectFor(next, 201)).origin).toBe(ORIGIN);
  });

  it.each(ATTACKS)('[CA-4.1] refresh recusado com next=%j não leva o ataque ao login', async (next) => {
    const location = await redirectFor(next, 401);
    expect(location.origin).toBe(ORIGIN);
    expect(location.pathname).toBe('/login');
    const carried = location.searchParams.get('next') ?? '/dashboard';
    expect(new URL(carried, ORIGIN).origin).toBe(ORIGIN);
    expect(carried).toMatch(/^\/(?![/\\])/);
  });
});
