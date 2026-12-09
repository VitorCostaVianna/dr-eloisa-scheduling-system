import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, routeFetch, WAIT } from '@/components/pending/pending-test-support';
import { PENDING_LABELS } from '@/components/pending/pending-texts';
import { DashboardNav } from './nav';

// Camada W. CA-3.22: contador de pedidos no menu. A atualização a cada troca de rota é
// provada no Playwright (e2e/fatia-3/pedidos.spec.ts), sem fixar como ela é feita.
vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard/agenda',
  useRouter: () => ({ refresh: vi.fn() }),
}));

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-23] contador de pedidos no menu', () => {
  // CA-3.22: Dado o painel, então pedidos pendentes aparecem em destaque com contador no menu.
  it.each([1, 3])('[CA-3.22] %i pendente(s): o item "Pedidos" leva o total', async (count) => {
    routeFetch(fetchMock, { 'GET /appointments/pending/count': () => json(200, { count }) });
    render(<DashboardNav pendingCount={count} />);
    const link = await screen.findByRole(
      'link',
      { name: PENDING_LABELS.navItemWithCount(count) },
      WAIT,
    );
    expect(link).toHaveAttribute('href', '/dashboard/pedidos');
  });

  it.each([0, undefined])('[CA-3.22] contagem %s: item "Pedidos" sem número', (count) => {
    routeFetch(fetchMock, {
      'GET /appointments/pending/count': () => json(200, { count: count ?? 0 }),
    });
    render(<DashboardNav pendingCount={count} />);
    expect(screen.getByRole('link', { name: PENDING_LABELS.navItem })).toHaveAttribute(
      'href',
      '/dashboard/pedidos',
    );
  });
});
