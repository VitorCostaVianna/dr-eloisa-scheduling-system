import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentUser } from './auth';

const redirect = vi.hoisted(() =>
  vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
);
vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => 'access_token=x' }) }));
vi.mock('next/navigation', () => ({ redirect }));

const fetchMock = vi.fn();
const respond = (status: number, body = 'erro') =>
  fetchMock.mockImplementation(async () => new Response(body, { status }));

beforeEach(() => {
  fetchMock.mockReset();
  redirect.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('getCurrentUser', () => {
  // API fora do ar não diz nada sobre a sessão: mandar para o login deslogaria à toa.
  it.each([500, 502, 503, 504])('%d em /auth/me devolve null, sem ir para o login', async (status) => {
    respond(status);
    await expect(getCurrentUser()).resolves.toBeNull();
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each([401, 403])('%d em /auth/me manda para o login', async (status) => {
    respond(status);
    await expect(getCurrentUser()).rejects.toThrow('redirect:/login');
  });

  it('200 devolve o usuário', async () => {
    respond(200, '{"id":"1","role":"DENTIST"}');
    await expect(getCurrentUser()).resolves.toEqual({ id: '1', role: 'DENTIST' });
  });
});
