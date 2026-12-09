import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicFetch } from './public-fetch';

// Camada W. Arquitetura 3.3: rotas `/public/*` sem cookie, sem refresh e sem redirect.

const redirectToLogin = vi.hoisted(() => vi.fn());
vi.mock('./session-redirect', () => ({ redirectToLogin }));

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  redirectToLogin.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('[W] publicFetch', () => {
  it('[W] chama o caminho na API com credentials "omit", mesmo se o chamador pedir "include"', async () => {
    fetchMock.mockResolvedValue(new Response('[]', { status: 200 }));

    await publicFetch('/public/procedures', { credentials: 'include' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URL(url).pathname).toBe('/public/procedures');
    expect(init.credentials).toBe('omit');
  });

  it('[W] repassa método, corpo e cabeçalhos', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 201 }));

    await publicFetch('/public/appointments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"a":1}',
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"a":1}');
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
  });

  it('[W] 401 volta como veio: uma chamada só, sem refresh e sem login', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 401 }));

    const res = await publicFetch('/public/procedures');

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(redirectToLogin).not.toHaveBeenCalled();
  });
});
