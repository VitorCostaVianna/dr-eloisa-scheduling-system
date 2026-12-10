import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, routeFetch, WAIT } from '@/components/pending/pending-test-support';
import LoginPage from './page';

// Camada W. CA-4.1: depois do login, a dentista cai no pedido do link.
const navigate = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: navigate, replace: navigate, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const REQUEST_PATH = '/dashboard/pedidos/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const fetchMock = vi.fn();

beforeEach(() => {
  navigate.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

async function logIn(search: string, status = 201) {
  window.history.replaceState(null, '', `/login${search}`);
  routeFetch(fetchMock, { 'POST /auth/login': () => json(status, {}) });
  const user = userEvent.setup();
  render(<LoginPage />);
  await user.type(screen.getByLabelText('Email'), 'dentista@example.com');
  await user.type(screen.getByLabelText('Senha'), 'senha-qualquer');
  await user.click(screen.getByRole('button', { name: 'Entrar' }));
}

async function destination(): Promise<unknown> {
  await waitFor(() => expect(navigate).toHaveBeenCalled(), WAIT);
  expect(navigate).toHaveBeenCalledTimes(1);
  return navigate.mock.calls[0][0];
}

const withNext = (next: string) => `?next=${encodeURIComponent(next)}`;

describe('[CA-4.1] login com ?next=', () => {
  it.each([REQUEST_PATH, '/dashboard/agenda?semana=2026-11-09'])(
    '[CA-4.1] next interno %s: vai para ele',
    async (next) => {
      await logIn(withNext(next));
      expect(await destination()).toBe(next);
    },
  );

  it('[CA-4.1] sem next: /dashboard', async () => {
    await logIn('');
    expect(await destination()).toBe('/dashboard');
  });

  it.each(['https://evil.com', '//evil.com', '/\\evil.com', 'javascript:alert(1)'])(
    '[CA-4.1] next de outra origem %j: /dashboard',
    async (next) => {
      await logIn(withNext(next));
      expect(await destination()).toBe('/dashboard');
    },
  );

  it('[CA-4.1] next=/.//evil.com não sai do site', async () => {
    await logIn(withNext('/.//evil.com'));
    expect(await destination()).toMatch(/^\/(?![/\\])/);
  });

  it('[CA-4.1] senha errada: não navega', async () => {
    await logIn(withNext(REQUEST_PATH), 401);
    expect(await screen.findByRole('alert', {}, WAIT)).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });
});
