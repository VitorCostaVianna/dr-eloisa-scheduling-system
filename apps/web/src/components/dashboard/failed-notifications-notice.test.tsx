import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpsStatusResponse } from '@sistema-agendamento/shared-types';
import { json, routeFetch, WAIT } from '@/components/pending/pending-test-support';
import { FailedNotificationsNotice } from './failed-notifications-notice';
import { OPS_TEXTS } from './ops-texts';

// Camada W. Arquitetura §11: e-mail que falhou de vez vira aviso no painel.
const nav = vi.hoisted(() => ({ pathname: '/dashboard/agenda' }));
vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const fetchMock = vi.fn();
beforeEach(() => {
  nav.pathname = '/dashboard/agenda';
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const status = (failedNotifications: number): OpsStatusResponse => ({
  failedNotifications,
  oldestPendingAt: null,
  jobs: [],
});
const serve = (handler: () => Response | Promise<Response>) =>
  routeFetch(fetchMock, { 'GET /ops/status': handler });
const reads = () =>
  fetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/ops/status');
/** Espera a leitura acontecer e a resposta ser processada. */
async function settled() {
  await waitFor(() => expect(reads()).toHaveLength(1), WAIT);
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
}

describe('aviso de e-mail com falha no painel', () => {
  it.each([1, 3])('%i falha(s): mostra o aviso com o total', async (count) => {
    serve(() => json(200, status(count)));
    render(<FailedNotificationsNotice />);
    expect(await screen.findByRole('status', {}, WAIT)).toHaveTextContent(
      OPS_TEXTS.failedNotifications(count),
    );
  });

  it('nenhuma falha: não mostra nada', async () => {
    serve(() => json(200, status(0)));
    const { container } = render(<FailedNotificationsNotice />);
    await settled();
    expect(container).toBeEmptyDOMElement();
  });

  it.each([429, 500])('leitura responde %i: não mostra nada', async (code) => {
    // Corpo com contagem de propósito: o status HTTP é que decide.
    serve(() => json(code, status(2)));
    const { container } = render(<FailedNotificationsNotice />);
    await settled();
    expect(container).toBeEmptyDOMElement();
  });

  it('falha de rede: não mostra nada', async () => {
    serve(() => Promise.reject(new TypeError('Failed to fetch')));
    const { container } = render(<FailedNotificationsNotice />);
    await settled();
    expect(container).toBeEmptyDOMElement();
  });

  it('lê uma vez por carga, sem reler na troca de rota', async () => {
    serve(() => json(200, status(2)));
    const { rerender } = render(<FailedNotificationsNotice />);
    await screen.findByRole('status', {}, WAIT);
    for (const pathname of ['/dashboard/pedidos', '/dashboard/bloqueios']) {
      nav.pathname = pathname;
      rerender(<FailedNotificationsNotice />);
    }
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(reads()).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent(OPS_TEXTS.failedNotifications(2));
  });
});
