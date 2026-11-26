import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProcedureDto } from '@sistema-agendamento/shared-types';
import { AppointmentDialog } from './appointment-dialog';
import { AppointmentForm } from './appointment-form';

// Camada W. Apoio do implementador (rodada 1 da revisão: I-2 e menores 1, 3, 4, 6). Os campos
// de texto usam fireEvent.change: aqui não se testa digitação.
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const fetchMock = vi.fn();
const WAIT = { timeout: 3000 };
const PROCEDURES: ProcedureDto[] = [];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type Handler = (body: Record<string, unknown>) => Response | Promise<Response>;

function routeFetch(routes: Record<string, Handler>) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handler = routes[`${init.method ?? 'GET'} ${new URL(url).pathname}`];
    if (!handler) return json(404, { code: 'NOT_FOUND' });
    return handler(init.body ? JSON.parse(init.body as string) : {});
  });
}

const okPreview: Handler = (b) =>
  json(200, { startAt: b.startAt, endAt: b.startAt, warnings: [], conflicts: [] });
const posts = () =>
  fetchMock.mock.calls.filter(
    ([url, init]) => init?.method === 'POST' && new URL(url).pathname === '/appointments',
  );
const save = () => screen.getByRole('button', { name: 'Salvar' });
const set = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

function fillContact() {
  set('Telefone', '(11) 98888-7777');
  set('Nome', 'Maria');
}

beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-34] prévia antes de salvar (apoio)', () => {
  it('[W] com a prévia do intervalo atual pendente, "Salvar" fica desabilitado, mostra "Verificando horário…" e Enter não envia', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routeFetch({
      'POST /appointments/preview': async (b) => {
        await gate;
        return okPreview(b);
      },
      'POST /appointments': () => json(201, { id: 'x' }),
    });
    render(<AppointmentForm procedures={PROCEDURES} initialDate="2026-11-09" initialTime="10:00" />);
    fillContact();

    expect(screen.getByText('Verificando horário…')).toBeInTheDocument();
    expect(save()).toBeDisabled();
    fireEvent.submit(save().closest('form')!);
    expect(posts()).toHaveLength(0);

    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(save()).toBeEnabled(), WAIT);
    expect(screen.queryByText('Verificando horário…')).not.toBeInTheDocument();
  });

  it('[W] prévia que falha mostra aviso não bloqueante e libera "Salvar"', async () => {
    routeFetch({
      'POST /appointments/preview': () => json(500, {}),
      'POST /appointments': () => json(201, { id: 'x' }),
    });
    const onDone = vi.fn();
    render(
      <AppointmentForm
        procedures={PROCEDURES}
        initialDate="2026-11-09"
        initialTime="10:00"
        onDone={onDone}
      />,
    );
    fillContact();
    expect(
      await screen.findByText(
        'Não foi possível verificar o horário; a agenda confere ao salvar.',
        {},
        WAIT,
      ),
    ).toBeInTheDocument();
    expect(save()).toBeEnabled();
    fireEvent.click(save());
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
  });

  it('[W] avisos e conflitos ficam numa região aria-live="polite"', async () => {
    routeFetch({
      'POST /appointments/preview': (b) =>
        json(200, {
          startAt: b.startAt,
          endAt: b.startAt,
          warnings: [{ kind: 'OUTSIDE_WORKING_HOURS' }],
          conflicts: [],
        }),
    });
    render(<AppointmentForm procedures={PROCEDURES} initialDate="2026-11-14" initialTime="10:00" />);
    const list = await screen.findByRole('list', { name: 'Avisos do horário' }, WAIT);
    expect(list.closest('[aria-live="polite"]')).not.toBeNull();
  });
});

describe('[RN-30] formulário de marcação (apoio)', () => {
  it('[W] mudar um campo depois de um erro limpa o alerta', async () => {
    routeFetch({
      'POST /appointments/preview': okPreview,
      'POST /appointments': () => json(500, {}),
    });
    render(<AppointmentForm procedures={PROCEDURES} initialDate="2026-11-09" initialTime="10:00" />);
    fillContact();
    await waitFor(() => expect(save()).toBeEnabled(), WAIT);
    fireEvent.click(save());
    expect(await screen.findByRole('alert', {}, WAIT)).toBeInTheDocument();

    set('Nome', 'Maria Souza');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[W] hora fora do passo de 15 min é recusada no cliente', async () => {
    routeFetch({
      'POST /appointments/preview': okPreview,
      'POST /appointments': () => json(201, { id: 'x' }),
    });
    render(<AppointmentForm procedures={PROCEDURES} initialDate="2026-11-09" initialTime="10:07" />);
    fillContact();
    fireEvent.submit(save().closest('form')!);
    expect(
      await screen.findByText('A hora deve ser em intervalos de 15 minutos (ex.: 10:00, 10:15).'),
    ).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });
});

describe('[RN-17] diálogo com envio em voo (apoio)', () => {
  it('[W] com o POST em voo, "Cancelar" fica desabilitado e Esc não fecha o diálogo', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routeFetch({
      'POST /appointments/preview': okPreview,
      'POST /appointments': async () => {
        await gate;
        return json(201, { id: 'x' });
      },
    });
    const onOpenChange = vi.fn();
    render(
      <AppointmentDialog
        open
        onOpenChange={onOpenChange}
        procedures={PROCEDURES}
        initial={{ date: '2026-11-09', time: '10:00' }}
      />,
    );
    fillContact();
    await waitFor(() => expect(save()).toBeEnabled(), WAIT);
    fireEvent.click(save());
    await waitFor(() => expect(posts()).toHaveLength(1), WAIT);

    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false), WAIT);
  });
});

describe('[RN-30] telefone trocado depois do lookup (apoio)', () => {
  const lookupMaria: Handler = () =>
    json(200, {
      patient: { id: 'p1', name: 'Maria Souza', phone: '+5531999990001', email: 'maria@example.com' },
    });

  it('[W] nome e e-mail preenchidos pelo lookup e não editados voltam a vazio; o checkbox some', async () => {
    routeFetch({ 'POST /appointments/preview': okPreview, 'POST /patients/lookup': lookupMaria });
    render(<AppointmentForm procedures={PROCEDURES} />);
    set('Telefone', '31999990001');
    fireEvent.blur(screen.getByLabelText('Telefone'));
    await waitFor(() => expect(screen.getByLabelText('Nome')).toHaveValue('Maria Souza'), WAIT);
    expect(screen.getByRole('checkbox', { name: 'Avisar paciente por e-mail' })).toBeInTheDocument();

    set('Telefone', '31999990010');

    expect(screen.getByLabelText('Nome')).toHaveValue('');
    expect(screen.getByLabelText('E-mail')).toHaveValue('');
    expect(screen.queryByRole('checkbox', { name: 'Avisar paciente por e-mail' })).not.toBeInTheDocument();
  });

  it('[W] campo editado depois do lookup fica como está', async () => {
    routeFetch({ 'POST /appointments/preview': okPreview, 'POST /patients/lookup': lookupMaria });
    render(<AppointmentForm procedures={PROCEDURES} />);
    set('Telefone', '31999990001');
    fireEvent.blur(screen.getByLabelText('Telefone'));
    await waitFor(() => expect(screen.getByLabelText('Nome')).toHaveValue('Maria Souza'), WAIT);
    set('Nome', 'Maria S.');

    set('Telefone', '31999990010');

    expect(screen.getByLabelText('Nome')).toHaveValue('Maria S.');
    expect(screen.getByLabelText('E-mail')).toHaveValue('');
  });
});
