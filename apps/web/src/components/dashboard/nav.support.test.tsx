import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, routeFetch, WAIT } from '@/components/pending/pending-test-support';
import { PENDING_LABELS } from '@/components/pending/pending-texts';
import { DashboardNav } from './nav';
import { notifyPendingCountChanged } from './pending-count-events';

const route = vi.hoisted(() => ({ path: '/dashboard/agenda' }));
vi.mock('next/navigation', () => ({ usePathname: () => route.path }));

const fetchMock = vi.fn();
let count = 0;
const link = (n: number) =>
  screen.findByRole('link', { name: PENDING_LABELS.navItemWithCount(n) }, WAIT);

beforeEach(() => {
  route.path = '/dashboard/agenda';
  count = 2;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  routeFetch(fetchMock, { 'GET /appointments/pending/count': () => json(200, { count }) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('contador do menu', () => {
  it('relê a contagem na troca de rota', async () => {
    const view = render(<DashboardNav pendingCount={2} />);
    await link(2);
    count = 3;
    route.path = '/dashboard/procedimentos';
    view.rerender(<DashboardNav pendingCount={2} />);
    expect(await link(3)).toBeInTheDocument();
  });

  it('relê a contagem quando uma decisão avisa, sem trocar de rota', async () => {
    render(<DashboardNav pendingCount={2} />);
    await link(2);
    count = 1;
    act(() => notifyPendingCountChanged());
    expect(await link(1)).toBeInTheDocument();
  });

  it('mantém a contagem anterior se a releitura falhar', async () => {
    render(<DashboardNav pendingCount={2} />);
    await link(2);
    fetchMock.mockRejectedValue(new TypeError('offline'));
    await act(async () => notifyPendingCountChanged());
    expect(await link(2)).toBeInTheDocument();
  });
});
