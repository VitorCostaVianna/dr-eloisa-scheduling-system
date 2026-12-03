import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AffectedAppointmentDto } from '@sistema-agendamento/shared-types';
import { messageFor } from '@/lib/api-errors';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { BlockForm } from './block-form';

// Apoio do implementador (Tarefa 12): o form hospeda o diálogo da prévia.
vi.setConfig({ testTimeout: 15_000 });

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const fetchMock = vi.fn();
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AFFECTED: AffectedAppointmentDto[] = [
  {
    id: A,
    startAt: clinicLocalToIso('2026-11-17', '14:00'),
    endAt: clinicLocalToIso('2026-11-17', '14:30'),
    patientName: 'Ana',
    procedureName: null,
    status: 'CONFIRMED',
    hasEmail: false,
  },
];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function route() {
  fetchMock.mockImplementation(async (url: string) =>
    new URL(url).pathname === '/blocks/preview'
      ? json(200, { startAt: '', endAt: '', affected: AFFECTED })
      : json(201, { id: 'b1' }),
  );
}

async function submitFullDays() {
  const user = userEvent.setup();
  const onDone = vi.fn();
  render(<BlockForm onDone={onDone} />);
  await user.click(screen.getByRole('radio', { name: 'Dia(s) inteiro(s)' }));
  fireEvent.change(screen.getByLabelText('De'), { target: { value: '2026-11-17' } });
  fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2026-11-17' } });
  await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
  await screen.findByText('Este bloqueio atinge 1 agendamento(s)');
  return { user, onDone };
}

const paths = () =>
  (fetchMock.mock.calls as [string][]).map(([url]) => new URL(url).pathname);

beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-43] BlockForm hospeda a prévia (apoio)', () => {
  it('[W] confirmar no diálogo cria, fecha o diálogo, chama onDone e refresh', async () => {
    route();
    const { user, onDone } = await submitFullDays();
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(paths()).toEqual(['/blocks/preview', '/blocks']);
    await waitFor(() =>
      expect(screen.queryByText('Este bloqueio atinge 1 agendamento(s)')).not.toBeInTheDocument(),
    );
  });

  it('[W] fechar o diálogo não cria nem atualiza, e o form pode enviar de novo', async () => {
    route();
    const { user, onDone } = await submitFullDays();
    await user.click(screen.getAllByRole('button', { name: 'Fechar' }).at(-1)!);
    await waitFor(() =>
      expect(screen.queryByText('Este bloqueio atinge 1 agendamento(s)')).not.toBeInTheDocument(),
    );
    expect(paths()).toEqual(['/blocks/preview']);
    expect(onDone).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Criar bloqueio' })).toBeEnabled();
  });
});

describe('[RN-43] BlockForm: 409 depois da prévia vazia (apoio)', () => {
  function routeEmptyThen409(details: unknown) {
    fetchMock.mockImplementation(async (url: string) =>
      new URL(url).pathname === '/blocks/preview'
        ? json(200, { startAt: '', endAt: '', affected: [] })
        : json(409, { statusCode: 409, code: 'BLOCK_AFFECTED_CHANGED', message: 'x', details }),
    );
  }

  async function submit() {
    const user = userEvent.setup();
    render(<BlockForm />);
    await user.click(screen.getByRole('radio', { name: 'Dia(s) inteiro(s)' }));
    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2026-11-17' } });
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2026-11-17' } });
    await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
    return user;
  }

  it('[W] 409 com details.affected abre o diálogo com a lista nova, "Manter" desmarcado e a mensagem', async () => {
    routeEmptyThen409({ affected: AFFECTED });
    await submit();
    expect(await screen.findByText('Este bloqueio atinge 1 agendamento(s)')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Manter' })).not.toBeChecked();
    expect(screen.getByRole('dialog')).toHaveTextContent(messageFor('BLOCK_AFFECTED_CHANGED'));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[W] 409 sem details.affected válido mostra a mensagem no form, sem diálogo', async () => {
    routeEmptyThen409({ affected: [{ id: 1 }] });
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      messageFor('BLOCK_AFFECTED_CHANGED'),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
