import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardLayout from './layout';

const redirect = vi.hoisted(() =>
  vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
);
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => 'access_token=x' }) }));
vi.mock('next/navigation', () => ({ redirect, usePathname: () => '/dashboard/agenda' }));

const fetchMock = vi.fn();
const respond = (status: number) =>
  fetchMock.mockImplementation(async () => new Response('{"id":"1","role":"DENTIST"}', { status }));
const render = () => DashboardLayout({ children: null, params: Promise.resolve({}) });

beforeEach(() => {
  fetchMock.mockReset();
  redirect.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('layout do painel e o limite de requisições da API', () => {
  // A API limita cada rota a 100/min por IP. O menu já lê a contagem no navegador; lê-la
  // também aqui dobrava o consumo a cada carga e o contador sumia com 429.
  it('só consulta a sessão: a contagem de pedidos fica por conta do menu', async () => {
    respond(200);
    await render();
    expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/auth/me',
    ]);
  });

  it('429 na consulta da sessão não desloga', async () => {
    respond(429);
    await expect(render()).resolves.toBeTruthy();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('401 na consulta da sessão manda para o login', async () => {
    respond(401);
    await expect(render()).rejects.toThrow('redirect:/login');
  });
});
