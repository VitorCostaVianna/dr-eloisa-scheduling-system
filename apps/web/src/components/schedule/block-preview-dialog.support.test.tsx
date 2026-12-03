import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AffectedAppointmentDto,
  CreateBlockRequest,
} from '@sistema-agendamento/shared-types';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { BlockPreviewDialog, parseAffectedList } from './block-preview-dialog';

// Apoio do implementador (Tarefa 12, rodada 1). Timeout: diálogo a frio no jsdom sob carga.
vi.setConfig({ testTimeout: 15_000 });

const fetchMock = vi.fn();
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REQUEST: CreateBlockRequest = { kind: 'FULL_DAYS', fromDate: '2026-11-17', toDate: '2026-11-17' };
const ANA: AffectedAppointmentDto = {
  id: A,
  startAt: clinicLocalToIso('2026-11-17', '14:00'),
  endAt: clinicLocalToIso('2026-11-17', '14:30'),
  patientName: 'Ana',
  procedureName: null,
  status: 'CONFIRMED',
  hasEmail: false,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setup() {
  const onClose = vi.fn();
  const onDone = vi.fn();
  render(
    <BlockPreviewDialog open request={REQUEST} affected={[ANA]} onClose={onClose} onDone={onDone} />,
  );
  return { user: userEvent.setup(), onClose, onDone };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-43] BlockPreviewDialog (apoio)', () => {
  it('[W] "Manter" é descrito pelo texto da própria linha', () => {
    setup();
    const box = screen.getByRole('checkbox', { name: 'Manter' });
    expect(box).toHaveAccessibleDescription(/Ana/);
    expect(box).toHaveAccessibleDescription(/14:00–14:30/);
  });

  it('[W] durante o envio os "Manter" ficam desabilitados', async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    const { user } = setup();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Manter' })).toHaveAttribute('aria-disabled', 'true'),
    );
  });

  it('[W] 409 sem lista válida: mensagem pedindo nova prévia, "Confirmar" desabilitado, "Fechar" funciona', async () => {
    fetchMock.mockResolvedValue(
      json(409, { statusCode: 409, code: 'BLOCK_AFFECTED_CHANGED', message: 'x' }),
    );
    const { user, onClose } = setup();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Feche e crie o bloqueio de novo');
    expect(screen.getByRole('button', { name: 'Confirmar' })).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('parseAffectedList (apoio)', () => {
  it('[U] aceita lista bem formada e recusa ausente, não-array ou item malformado', () => {
    expect(parseAffectedList([ANA])).toEqual([ANA]);
    expect(parseAffectedList([])).toEqual([]);
    expect(parseAffectedList(undefined)).toBeNull();
    expect(parseAffectedList('x')).toBeNull();
    expect(parseAffectedList([{ ...ANA, startAt: 1 }])).toBeNull();
    expect(parseAffectedList([{ id: A }])).toBeNull();
  });
});
