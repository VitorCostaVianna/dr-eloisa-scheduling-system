import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { CANCELLATION_TOKEN_MAX } from '@sistema-agendamento/shared-types';
import { CancelByLink } from './cancel-by-link';
import { CANCELLATION_LABELS, CANCELLATION_TEXTS } from './cancellation-texts';

const fetchMock = vi.fn();
const sentTokens = () =>
  (fetchMock.mock.calls as [string, RequestInit][]).map(
    ([, init]) => (JSON.parse(init.body as string) as { token: string }).token,
  );

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
    const { token } = JSON.parse(init.body as string) as { token: string };
    const found = token === 'bom';
    const body = found
      ? {
          startAt: '2026-11-09T11:00:00.000Z',
          endAt: '2026-11-09T12:00:00.000Z',
          procedureName: null,
          status: 'CONFIRMED',
          canCancel: true,
        }
      : { code: 'INVALID_LINK', message: 'x' };
    return new Response(JSON.stringify(body), { status: found ? 200 : 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(token: string) {
  window.history.replaceState(null, '', `/cancelar#${token}`);
  render(<CancelByLink />);
}

describe('fragmento do link', () => {
  // A API recusaria com 400 (DTO), então nem vale a requisição.
  it('acima do limite do DTO: "link inválido" sem requisição', async () => {
    open('a'.repeat(CANCELLATION_TOKEN_MAX + 1));

    expect(await screen.findByText(CANCELLATION_TEXTS.invalidLink)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no limite do DTO: pergunta à API', async () => {
    const token = 'a'.repeat(CANCELLATION_TOKEN_MAX);
    open(token);

    expect(await screen.findByText(CANCELLATION_TEXTS.invalidLink)).toBeInTheDocument();
    expect(sentTokens()).toEqual([token]);
  });

  // Colar o link certo na aba do truncado só troca o fragmento: o navegador não recarrega.
  it('trocado na mesma aba: consulta o novo link', async () => {
    open('cortado');
    await screen.findByText(CANCELLATION_TEXTS.invalidLink);

    await act(async () => {
      window.history.replaceState(null, '', '/cancelar#bom');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    expect(await screen.findByRole('button', { name: CANCELLATION_LABELS.cancel })).toBeEnabled();
    expect(sentTokens()).toEqual(['cortado', 'bom']);
  });
});
