import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AppointmentDto } from '@sistema-agendamento/shared-types';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { AppointmentDetail } from './appointment-detail';

// Camada W. Apoio do implementador (Tarefa 11, rodada 1 da revisão: M2 a M6). O `[CA]` do
// detalhe fica em appointment-detail.test.tsx (testador); aqui só o comportamento de apoio.
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
// Mesmo motivo de appointment-detail.test.tsx: primeiro render de diálogo a frio no jsdom sob
// carga passa dos 5 s; cada espera tem teto próprio de 3 s.
vi.setConfig({ testTimeout: 15_000 });

const fetchMock = vi.fn();
const WAIT = { timeout: 3000 };
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DETAIL = `/appointments/${ID}`;

function appointment(overrides: Partial<AppointmentDto> = {}): AppointmentDto {
  return {
    id: ID,
    status: 'CONFIRMED',
    source: 'DENTIST',
    startAt: clinicLocalToIso('2026-11-09', '09:00'),
    endAt: clinicLocalToIso('2026-11-09', '09:30'),
    serviceId: null,
    procedureName: null,
    contactName: 'Maria',
    contactEmail: 'maria@x.com',
    notes: null,
    patient: { id: 'p1', name: 'Maria', phone: '+5511988887777', email: 'maria@x.com' },
    patientDiffers: { name: false, email: false },
    confirmedAt: null,
    cancelledBy: null,
    cancelReason: null,
    closedAt: null,
    allowedActions: ['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT'],
    ...overrides,
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type Handler = () => Response | Promise<Response>;
function routeFetch(routes: Record<string, Handler>) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handler = routes[`${init.method ?? 'GET'} ${new URL(url).pathname}`];
    if (!handler) return json(404, { code: 'NOT_FOUND' });
    return handler();
  });
}

const okPreview: Handler = () => json(200, { startAt: '', endAt: '', warnings: [], conflicts: [] });
const invalidState = () => json(409, { code: 'INVALID_STATE', details: { currentStatus: 'CANCELLED' } });

async function loaded(): Promise<HTMLElement> {
  const section = screen.getByRole('region', { name: 'Detalhe do agendamento' });
  await waitFor(() => expect(section.querySelector('[data-field="status"]')).not.toBeNull(), WAIT);
  return section;
}

const notify = () => screen.getByRole('checkbox', { name: 'Avisar paciente por e-mail' });

beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-37] cancelar: cada abertura começa do padrão (apoio)', () => {
  it('[W] M2/M3: reaberto, "Avisar paciente" volta marcado e o erro anterior some', async () => {
    routeFetch({
      [`GET ${DETAIL}`]: () => json(200, appointment()),
      [`POST ${DETAIL}/cancel`]: () => json(500, {}),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentDetail appointmentId={ID} procedures={[]} />);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Cancelar agendamento' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Avisar paciente por e-mail' }, WAIT));
    expect(notify()).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Sim, cancelar' }));
    expect(await screen.findByText('Algo deu errado. Tente de novo.', {}, WAIT)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sim, cancelar' })).toBeNull(), WAIT);

    await user.click(screen.getByRole('button', { name: 'Cancelar agendamento' }));
    await screen.findByRole('button', { name: 'Sim, cancelar' }, WAIT);
    expect(notify()).toBeChecked();
    expect(screen.queryByText('Algo deu errado. Tente de novo.')).toBeNull();
  });
});

describe('[RN-36] foco e estado entre modos (apoio)', () => {
  it('[W] M4: Remarcar foca "Data"; Voltar foca o detalhe; Editar contato foca "Nome"', async () => {
    routeFetch({ [`GET ${DETAIL}`]: () => json(200, appointment()), 'POST /appointments/preview': okPreview });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentDetail appointmentId={ID} procedures={[]} />);
    const section = await loaded();

    await user.click(screen.getByRole('button', { name: 'Remarcar' }));
    await waitFor(() => expect(screen.getByLabelText('Data')).toHaveFocus(), WAIT);
    await user.click(screen.getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(section).toHaveFocus(), WAIT);
    await user.click(screen.getByRole('button', { name: 'Editar contato' }));
    await waitFor(() => expect(screen.getByLabelText('Nome')).toHaveFocus(), WAIT);
  });

  it('[W] M4: "Faltou" foca "Confirmar"; "Voltar" devolve o foco a "Faltou"', async () => {
    routeFetch({
      [`GET ${DETAIL}`]: () => json(200, appointment({ allowedActions: ['COMPLETE', 'NO_SHOW'] })),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentDetail appointmentId={ID} procedures={[]} />);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Faltou' }));
    const confirm = await screen.findByRole('group', { name: 'Confirmar desfecho' }, WAIT);
    await waitFor(() => expect(within(confirm).getByRole('button', { name: 'Confirmar' })).toHaveFocus(), WAIT);
    await user.click(within(confirm).getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Faltou' })).toHaveFocus(), WAIT);
  });

  it('[W] M4: depois de cancelar, o foco vai para o detalhe', async () => {
    routeFetch({
      [`GET ${DETAIL}`]: () => json(200, appointment()),
      [`POST ${DETAIL}/cancel`]: () => json(200, appointment({ status: 'CANCELLED', allowedActions: [] })),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentDetail appointmentId={ID} procedures={[]} />);
    const section = await loaded();
    await user.click(screen.getByRole('button', { name: 'Cancelar agendamento' }));
    await user.click(await screen.findByRole('button', { name: 'Sim, cancelar' }, WAIT));
    await waitFor(() => expect(section.querySelector('[data-field="status"]')).toHaveTextContent('Cancelado'), WAIT);
    await waitFor(() => expect(section).toHaveFocus(), WAIT);
  });

  it('[W] M5: entre o 409 e a releitura, as ações ficam desabilitadas', async () => {
    let releaseRead!: () => void;
    let reads = 0;
    routeFetch({
      [`GET ${DETAIL}`]: () => {
        reads++;
        if (reads === 1) return json(200, appointment());
        return new Promise<Response>((resolve) => {
          releaseRead = () => resolve(json(200, appointment({ status: 'CANCELLED', allowedActions: [] })));
        });
      },
      [`POST ${DETAIL}/cancel`]: invalidState,
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentDetail appointmentId={ID} procedures={[]} />);
    const section = await loaded();
    await user.click(screen.getByRole('button', { name: 'Cancelar agendamento' }));
    await user.click(await screen.findByRole('button', { name: 'Sim, cancelar' }, WAIT));
    await screen.findByText(/Esse agendamento mudou/, {}, WAIT);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Remarcar' })).toBeDisabled(), WAIT);
    expect(screen.getByRole('button', { name: 'Editar contato' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancelar agendamento' })).toBeDisabled();

    releaseRead();
    await waitFor(() => expect(section.querySelector('[data-field="status"]')).toHaveTextContent('Cancelado'), WAIT);
  });

  it('[W] M6: ação que dá certo depois de uma releitura falha tira o aviso de carga', async () => {
    let reads = 0;
    let outcome = 0;
    const started = appointment({ allowedActions: ['COMPLETE', 'NO_SHOW'] });
    routeFetch({
      [`GET ${DETAIL}`]: () => (reads++ === 0 ? json(200, started) : json(500, {})),
      [`POST ${DETAIL}/no-show`]: () =>
        outcome++ === 0 ? invalidState() : json(200, { ...started, status: 'NO_SHOW', allowedActions: [] }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentDetail appointmentId={ID} procedures={[]} />);
    const section = await loaded();

    await user.click(screen.getByRole('button', { name: 'Faltou' }));
    await user.click(await screen.findByRole('button', { name: 'Confirmar' }, WAIT));
    const loadFailed = 'Não foi possível carregar o agendamento. Tente de novo.';
    expect(await screen.findByText(loadFailed, {}, WAIT)).toBeInTheDocument();

    await waitFor(() => expect(screen.getByRole('button', { name: 'Faltou' })).toBeEnabled(), WAIT);
    await user.click(screen.getByRole('button', { name: 'Faltou' }));
    await user.click(await screen.findByRole('button', { name: 'Confirmar' }, WAIT));
    await waitFor(() => expect(section.querySelector('[data-field="status"]')).toHaveTextContent('Faltou'), WAIT);
    expect(screen.queryByText(loadFailed)).toBeNull();
  });
});
