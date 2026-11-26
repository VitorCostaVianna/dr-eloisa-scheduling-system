import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AppointmentPreviewResponse,
  PatientSummaryDto,
  SlotWarningDto,
} from '@sistema-agendamento/shared-types';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { AppointmentForm } from './appointment-form';

// Camada W. Tarefa 10, rodada 1 (achados I-1 e I-2 da revisão): corridas entre o que a dentista
// digita e respostas atrasadas da API. Cada resposta é segurada por uma promise (`deferred`)
// e liberada na ordem que o cenário pede.

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const fetchMock = vi.fn();
const WAIT = { timeout: 3000 };
// Cada teste segura 2 ou 3 respostas da API, espera o debounce da prévia (300 ms) e deixa
// respostas atrasadas assentarem: sozinho leva ~2 s, mas na suíte do escopo (arquivos em
// paralelo) o jsdom fica ~3x mais lento e passou dos 5 s padrão. Limite só destes testes.
const RACE_TIMEOUT = 15_000;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

type Handler = (body: unknown) => Response | Promise<Response>;

function routeFetch(routes: Record<string, Handler>) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
    const handler = routes[key];
    if (!handler) return jsonResponse(404, { code: 'NOT_FOUND', message: key });
    return handler(init.body ? JSON.parse(init.body as string) : undefined);
  });
}

function bodiesTo(method: string, path: string): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([url, init]) => (init?.method ?? 'GET') === method && new URL(url).pathname === path)
    .map(([, init]) => JSON.parse(init.body as string));
}

function preview(body: unknown, warnings: SlotWarningDto[] = []): Response {
  const { startAt, durationMinutes } = body as { startAt: string; durationMinutes: number };
  const endAt = new Date(Date.parse(startAt) + durationMinutes * 60_000).toISOString();
  const res: AppointmentPreviewResponse = { startAt, endAt, warnings, conflicts: [] };
  return jsonResponse(200, res);
}

/** Deixa promessas e timers curtos assentarem (a resposta liberada ser processada). */
async function settle(ms = 200) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

const ANA: PatientSummaryDto = {
  id: 'pA',
  name: 'Ana Lima',
  phone: '+5531999990001',
  email: 'ana@example.com',
};
const PHONE_A = '(31) 99999-0001';
const PHONE_B = '(31) 99999-0010';

const saveButton = () => screen.getByRole('button', { name: 'Salvar' });
const notifyBox = () => screen.queryByRole('checkbox', { name: 'Avisar paciente por e-mail' });

beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-37] busca de paciente não vaza dados para outro telefone', () => {
  // CA-2.2: Dado um paciente com telefone `+5511988887777`, quando a dentista digita
  // `11988887777` numa nova marcação, então o sistema encontra o paciente existente e não
  // cria outro. RN-37: o aviso por e-mail só aparece se houver e-mail.
  // Achado I-1: a resposta da busca de A, chegando depois que o telefone virou B, não pode
  // preencher nome/e-mail de A na marcação de B.
  it('[CA-2.2] lookup de A pendente, telefone trocado para B: a resposta de A não preenche nada', async () => {
    // Dado a busca de A segurada
    const lookupA = deferred<Response>();
    routeFetch({
      'POST /appointments/preview': (b) => preview(b),
      'POST /patients/lookup': (b) =>
        (b as { phone: string }).phone === PHONE_A
          ? lookupA.promise
          : jsonResponse(200, { patient: null }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={[]} />);
    const phone = screen.getByLabelText('Telefone');

    // Quando digita o telefone de A e sai do campo (busca em voo)
    await user.type(phone, PHONE_A);
    await user.tab();
    await waitFor(() => expect(bodiesTo('POST', '/patients/lookup')).toHaveLength(1), WAIT);
    // E volta ao campo e corrige para B, sem sair dele
    await user.clear(phone);
    await user.type(phone, PHONE_B);
    // E só então a resposta de A chega
    lookupA.resolve(jsonResponse(200, { patient: ANA }));
    await settle();

    // Então nada de A aparece
    expect(screen.getByLabelText('Telefone')).toHaveValue(PHONE_B);
    expect(screen.getByLabelText('Nome')).toHaveValue('');
    expect(screen.getByLabelText('E-mail')).toHaveValue('');
    expect(screen.queryByText(/Paciente já cadastrado/)).not.toBeInTheDocument();
    expect(notifyBox()).not.toBeInTheDocument();
  }, RACE_TIMEOUT);

  it('[CA-2.2] trocar o telefone depois do lookup limpa nome e e-mail não editados; o checkbox some', async () => {
    // Dado A achado pelo telefone, com nome e e-mail preenchidos pelo lookup
    routeFetch({
      'POST /appointments/preview': (b) => preview(b),
      'POST /patients/lookup': (b) =>
        jsonResponse(200, { patient: (b as { phone: string }).phone === PHONE_A ? ANA : null }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={[]} />);
    const phone = screen.getByLabelText('Telefone');
    await user.type(phone, PHONE_A);
    await user.tab();
    expect(await screen.findByText('Paciente já cadastrado: Ana Lima', {}, WAIT)).toBeInTheDocument();
    expect(screen.getByLabelText('Nome')).toHaveValue('Ana Lima');
    expect(screen.getByLabelText('E-mail')).toHaveValue('ana@example.com');
    expect(notifyBox()).toBeInTheDocument();

    // Quando troca o telefone para B (sem cadastro) e sai do campo
    await user.clear(phone);
    await user.type(phone, PHONE_B);
    await user.tab();
    await waitFor(() => expect(bodiesTo('POST', '/patients/lookup')).toHaveLength(2), WAIT);
    await settle();

    // Então nome e e-mail de A somem, junto com a mensagem e o checkbox
    expect(screen.getByLabelText('Nome')).toHaveValue('');
    expect(screen.getByLabelText('E-mail')).toHaveValue('');
    expect(screen.queryByText(/Paciente já cadastrado/)).not.toBeInTheDocument();
    expect(notifyBox()).not.toBeInTheDocument();
  }, RACE_TIMEOUT);

  it('[CA-2.2] nome editado depois do lookup fica ao trocar o telefone; o e-mail automático some', async () => {
    // Dado A achado e o nome editado por ela
    routeFetch({
      'POST /appointments/preview': (b) => preview(b),
      'POST /patients/lookup': (b) =>
        jsonResponse(200, { patient: (b as { phone: string }).phone === PHONE_A ? ANA : null }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={[]} />);
    const phone = screen.getByLabelText('Telefone');
    await user.type(phone, PHONE_A);
    await user.tab();
    expect(await screen.findByText('Paciente já cadastrado: Ana Lima', {}, WAIT)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Nome'), ' Souza');
    expect(screen.getByLabelText('Nome')).toHaveValue('Ana Lima Souza');

    // Quando troca o telefone para B e sai do campo
    await user.clear(phone);
    await user.type(phone, PHONE_B);
    await user.tab();
    await waitFor(() => expect(bodiesTo('POST', '/patients/lookup')).toHaveLength(2), WAIT);
    await settle();

    // Então o nome editado fica; o e-mail, que veio do lookup, some com o checkbox
    expect(screen.getByLabelText('Nome')).toHaveValue('Ana Lima Souza');
    expect(screen.getByLabelText('E-mail')).toHaveValue('');
    expect(notifyBox()).not.toBeInTheDocument();
  }, RACE_TIMEOUT);
});

describe('[RN-34] aviso de encaixe antes de salvar', () => {
  // CA-2.5: Dado segunda 09/11, quando ela marca às 11:30 (almoço), às 07:00, às 17:30, num
  // sábado, em 20/11 (feriado) ou dentro de um bloqueio, então é aceito (encaixe, RN-34) e a
  // tela mostrou o aviso correspondente antes de salvar.
  // Achado I-2: sem a prévia do intervalo atual, a tela ainda não mostrou aviso nenhum.
  it('[CA-2.5] prévia pendente: "Verificando horário…", Salvar desabilitado e Enter não envia; ao chegar, o aviso aparece e libera', async () => {
    // Dado a prévia de 09/11 11:30 segurada
    const gate = deferred<void>();
    routeFetch({
      'POST /appointments/preview': async (b) => {
        await gate.promise;
        return preview(b, [{ kind: 'OUTSIDE_WORKING_HOURS' }]);
      },
      'POST /patients/lookup': () => jsonResponse(200, { patient: null }),
      'POST /appointments': () => jsonResponse(201, { id: 'n1', status: 'CONFIRMED' }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={[]} initialDate="2026-11-09" initialTime="11:30" />);
    await user.type(screen.getByLabelText('Telefone'), '(11) 98888-7777');
    await user.type(screen.getByLabelText('Nome'), 'Maria');
    await waitFor(() => expect(bodiesTo('POST', '/appointments/preview').length).toBeGreaterThanOrEqual(1), WAIT);

    // Então, com a prévia em voo, a tela diz que está verificando e não deixa salvar
    expect(screen.getByText('Verificando horário…')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    // E o Enter no campo Nome não envia
    await user.type(screen.getByLabelText('Nome'), '{Enter}');
    fireEvent.submit(saveButton().closest('form')!);
    await settle(100);
    expect(bodiesTo('POST', '/appointments')).toHaveLength(0);

    // Quando a prévia chega
    gate.resolve();

    // Então o aviso aparece antes de salvar e o botão é liberado
    expect(
      await screen.findByText('Fora do horário de atendimento', { exact: true }, WAIT),
    ).toBeInTheDocument();
    expect(screen.queryByText('Verificando horário…')).not.toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());
    await waitFor(() => expect(bodiesTo('POST', '/appointments')).toHaveLength(1), WAIT);
    expect(bodiesTo('POST', '/appointments')[0]).toMatchObject({
      startAt: clinicLocalToIso('2026-11-09', '11:30'),
    });
  }, RACE_TIMEOUT);

  it('[CA-2.5] prévia falhou: aviso não bloqueante e Salvar liberado', async () => {
    // Dado a prévia respondendo 500
    routeFetch({
      'POST /appointments/preview': () => jsonResponse(500, {}),
      'POST /patients/lookup': () => jsonResponse(200, { patient: null }),
      'POST /appointments': () => jsonResponse(201, { id: 'n1', status: 'CONFIRMED' }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={[]} initialDate="2026-11-09" initialTime="11:30" />);
    await user.type(screen.getByLabelText('Telefone'), '(11) 98888-7777');
    await user.type(screen.getByLabelText('Nome'), 'Maria');

    // Então aparece o aviso de que o horário não foi verificado, e dá para salvar
    expect(
      await screen.findByText(/Não foi possível verificar o horário/, {}, WAIT),
    ).toBeInTheDocument();
    expect(screen.queryByText('Verificando horário…')).not.toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());
    await waitFor(() => expect(bodiesTo('POST', '/appointments')).toHaveLength(1), WAIT);
  }, RACE_TIMEOUT);

  it('[CA-2.5] prévia de um intervalo antigo chegando depois da atual não substitui os avisos', async () => {
    // Dado prévias seguradas por horário: 09:00 (antiga) e 11:30 (atual)
    const gates: Record<string, ReturnType<typeof deferred<void>>> = {
      [clinicLocalToIso('2026-11-20', '09:00')]: deferred<void>(),
      [clinicLocalToIso('2026-11-09', '11:30')]: deferred<void>(),
    };
    const warningsFor: Record<string, SlotWarningDto[]> = {
      [clinicLocalToIso('2026-11-20', '09:00')]: [{ kind: 'HOLIDAY', holidayName: 'Consciência Negra' }],
      [clinicLocalToIso('2026-11-09', '11:30')]: [{ kind: 'OUTSIDE_WORKING_HOURS' }],
    };
    routeFetch({
      'POST /appointments/preview': async (b) => {
        const { startAt } = b as { startAt: string };
        await gates[startAt]?.promise;
        return preview(b, warningsFor[startAt] ?? []);
      },
      'POST /patients/lookup': () => jsonResponse(200, { patient: null }),
    });
    render(<AppointmentForm procedures={[]} initialDate="2026-11-20" initialTime="09:00" />);
    // A prévia de 20/11 09:00 sai e fica em voo
    await waitFor(() => expect(bodiesTo('POST', '/appointments/preview')).toHaveLength(1), WAIT);

    // Quando ela muda para 09/11 11:30 e a prévia atual chega primeiro
    fireEvent.change(screen.getByLabelText('Data'), { target: { value: '2026-11-09' } });
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '11:30' } });
    await waitFor(
      () =>
        expect(bodiesTo('POST', '/appointments/preview').at(-1)).toMatchObject({
          startAt: clinicLocalToIso('2026-11-09', '11:30'),
        }),
      WAIT,
    );
    gates[clinicLocalToIso('2026-11-09', '11:30')].resolve();
    expect(
      await screen.findByText('Fora do horário de atendimento', { exact: true }, WAIT),
    ).toBeInTheDocument();

    // E só depois a antiga (feriado) responde
    gates[clinicLocalToIso('2026-11-20', '09:00')].resolve();
    await settle();

    // Então continuam os avisos da atual
    expect(screen.getByText('Fora do horário de atendimento', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/Dia de feriado/)).not.toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  }, RACE_TIMEOUT);
});
