import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AppointmentDto,
  AppointmentPreviewResponse,
  DentistAction,
  ProcedureDto,
} from '@sistema-agendamento/shared-types';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { AppointmentDetail } from './appointment-detail';

// Camada W. Tarefa 11 da fatia 2: detalhe do agendamento e as ações do painel, com `apiFetch`
// sobre `fetch` mockado. Os botões vêm só de `allowedActions` (a tela não calcula tempo).

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

// Mesmo motivo da Tarefa 10 (appointment-form.test.tsx): na suíte do escopo, com arquivos em
// paralelo, o primeiro render de diálogo a frio no jsdom passou dos 5 s padrão. Cada espera tem
// teto próprio de 3 s (WAIT), então lentidão real do componente continua reprovando.
vi.setConfig({ testTimeout: 15_000 });

const fetchMock = vi.fn();
const WAIT = { timeout: 3000 };
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DETAIL_PATH = `/appointments/${ID}`;

const PROCEDURES: ProcedureDto[] = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Limpeza', durationMinutes: 30, active: true },
];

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
    confirmedAt: clinicLocalToIso('2026-11-02', '10:00'),
    cancelledBy: null,
    cancelReason: null,
    closedAt: null,
    allowedActions: ['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT'],
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type Handler = (body: unknown) => Response | Promise<Response>;

/** Roteia o fetch por "MÉTODO /caminho"; rota não prevista responde 404 (e aparece no teste). */
function routeFetch(routes: Record<string, Handler>) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
    const handler = routes[key];
    if (!handler) return jsonResponse(404, { code: 'NOT_FOUND', message: key });
    return handler(init.body ? JSON.parse(init.body as string) : undefined);
  });
}

function callsTo(method: string, path: string) {
  return fetchMock.mock.calls.filter(
    ([url, init]) => (init?.method ?? 'GET') === method && new URL(url).pathname === path,
  );
}

/** Prévia que ecoa o intervalo pedido, sem avisos nem conflitos. */
const previewHandler: Handler = (body) => {
  const { startAt, durationMinutes } = body as { startAt: string; durationMinutes: number };
  const endAt = new Date(Date.parse(startAt) + durationMinutes * 60_000).toISOString();
  const res: AppointmentPreviewResponse = { startAt, endAt, warnings: [], conflicts: [] };
  return jsonResponse(200, res);
};

/** O detalhe carregado: a seção já mostra o status do agendamento. */
async function detailLoaded(): Promise<HTMLElement> {
  const section = screen.getByRole('region', { name: 'Detalhe do agendamento' });
  await waitFor(() => expect(section.querySelector('[data-field="status"]')).not.toBeNull(), WAIT);
  return section;
}

function renderDetail(dto: AppointmentDto) {
  routeFetch({
    [`GET ${DETAIL_PATH}`]: () => jsonResponse(200, dto),
    'POST /appointments/preview': previewHandler,
  });
  render(<AppointmentDetail appointmentId={ID} procedures={PROCEDURES} />);
}

const ACTION_BUTTONS = ['Remarcar', 'Editar contato', 'Cancelar agendamento', 'Concluído', 'Faltou'];

/** Nomes dos botões de ação visíveis no detalhe (de qualquer grupo), na ordem da lista acima. */
function visibleActionButtons(): string[] {
  return ACTION_BUTTONS.filter((name) => screen.queryByRole('button', { name }) !== null);
}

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

describe('[RN-36] concluído / faltou só pelas ações permitidas', () => {
  // CA-2.10: Dado um `CONFIRMED` que já começou, quando ela marca "faltou", então `NO_SHOW`;
  // antes do início, a ação não está disponível e a API recusa.
  // (Camada W: "não está disponível" = a tela só mostra o que vem em `allowedActions`.)
  const cases: { given: string; allowed: DentistAction[]; expected: string[] }[] = [
    {
      given: 'antes do início (RESCHEDULE, CANCEL, EDIT_CONTACT)',
      allowed: ['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT'],
      expected: ['Remarcar', 'Editar contato', 'Cancelar agendamento'],
    },
    {
      given: 'já começou (COMPLETE, NO_SHOW)',
      allowed: ['COMPLETE', 'NO_SHOW'],
      expected: ['Concluído', 'Faltou'],
    },
    { given: 'encerrado (nenhuma ação)', allowed: [], expected: [] },
  ];

  it.each(cases)('[CA-2.10] $given: só os botões de allowedActions', async ({ allowed, expected }) => {
    // Dado o detalhe com essas ações permitidas
    renderDetail(appointment({ allowedActions: allowed }));

    // Quando o detalhe carrega
    await detailLoaded();

    // Então os botões de ação são exatamente os permitidos
    expect(visibleActionButtons()).toEqual(expected);
  });

  it('[CA-2.10] já começou: "Faltou" pede confirmação e envia POST /no-show; o detalhe mostra "Faltou"', async () => {
    // Dado um CONFIRMED que já começou
    const started = appointment({ allowedActions: ['COMPLETE', 'NO_SHOW'] });
    routeFetch({
      [`GET ${DETAIL_PATH}`]: () => jsonResponse(200, started),
      [`POST ${DETAIL_PATH}/no-show`]: () =>
        jsonResponse(200, { ...started, status: 'NO_SHOW', allowedActions: [] }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentDetail appointmentId={ID} procedures={PROCEDURES} />);
    const section = await detailLoaded();

    // Quando marca "Faltou" e confirma
    await user.click(screen.getByRole('button', { name: 'Faltou' }));
    const confirm = await screen.findByRole('group', { name: 'Confirmar desfecho' }, WAIT);
    expect(confirm).toHaveTextContent('Marcar como “Faltou”?');
    expect(callsTo('POST', `${DETAIL_PATH}/no-show`)).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Confirmar' }));

    // Então um POST /no-show, o detalhe mostra "Faltou" e a agenda atualiza
    await waitFor(
      () => expect(section.querySelector('[data-field="status"]')).toHaveTextContent('Faltou'),
      WAIT,
    );
    expect(callsTo('POST', `${DETAIL_PATH}/no-show`)).toHaveLength(1);
    expect(refresh).toHaveBeenCalled();
    expect(visibleActionButtons()).toEqual([]);
  });
});

describe('[RN-32] cancelar com o estado mudado em outra aba', () => {
  // CA-2.14: Dado duas abas abertas, quando uma move o agendamento e a outra tenta cancelar o
  // mesmo agendamento já movido, então a ação segue a regra (cancelamento de `CONFIRMED` é
  // válido); dado que uma aba cancelou, a outra tentando mover recebe 409 com o estado atual.
  // (Camada W, cenário do brief: a ação desta aba responde 409 INVALID_STATE com
  // `currentStatus = CANCELLED`; a tela mostra a mensagem e recarrega o detalhe.)
  it('[CA-2.14] 409 INVALID_STATE ao cancelar: "Esse agendamento mudou…", refresh e o detalhe recarregado mostra "Cancelado"', async () => {
    // Dado o detalhe CONFIRMED nesta aba e a outra aba já tendo cancelado
    const confirmed = appointment();
    const cancelled = appointment({
      status: 'CANCELLED',
      cancelledBy: 'DENTIST',
      cancelReason: 'DENTIST',
      closedAt: clinicLocalToIso('2026-11-05', '10:00'),
      allowedActions: [],
    });
    let detailReads = 0;
    routeFetch({
      [`GET ${DETAIL_PATH}`]: () => jsonResponse(200, detailReads++ === 0 ? confirmed : cancelled),
      [`POST ${DETAIL_PATH}/cancel`]: () =>
        jsonResponse(409, {
          statusCode: 409,
          error: 'Conflict',
          code: 'INVALID_STATE',
          message: 'estado inválido',
          details: { currentStatus: 'CANCELLED' },
        }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentDetail appointmentId={ID} procedures={PROCEDURES} />);
    const section = await detailLoaded();
    expect(section.querySelector('[data-field="status"]')).toHaveTextContent('Confirmado');

    // Quando tenta cancelar nesta aba
    await user.click(screen.getByRole('button', { name: 'Cancelar agendamento' }));
    await user.click(await screen.findByRole('button', { name: 'Sim, cancelar' }, WAIT));

    // Então a mensagem do INVALID_STATE aparece, a agenda atualiza e o detalhe é relido
    expect(
      await screen.findByText(
        'Esse agendamento mudou enquanto você editava. Atualize a agenda.',
        { exact: true },
        WAIT,
      ),
    ).toBeInTheDocument();
    await waitFor(
      () => expect(section.querySelector('[data-field="status"]')).toHaveTextContent('Cancelado'),
      WAIT,
    );
    expect(refresh).toHaveBeenCalled();
    expect(callsTo('POST', `${DETAIL_PATH}/cancel`)).toHaveLength(1);
    expect(callsTo('GET', DETAIL_PATH)).toHaveLength(2);
    // E o estado atual não oferece mais ação nenhuma
    expect(visibleActionButtons()).toEqual([]);
  });
});

describe('[RN-31] remarcar com o estado mudado em outra aba', () => {
  // CA-2.14: Dado duas abas abertas, quando uma move o agendamento e a outra tenta cancelar o
  // mesmo agendamento já movido, então a ação segue a regra (cancelamento de `CONFIRMED` é
  // válido); dado que uma aba cancelou, a outra tentando mover recebe 409 com o estado atual.
  // (Camada W, variante literal "mover": o PATCH /schedule desta aba responde 409
  // INVALID_STATE com `currentStatus = CANCELLED`.)
  it('[CA-2.14] 409 INVALID_STATE ao remarcar: "Esse agendamento mudou…", refresh e o detalhe recarregado mostra "Cancelado"', async () => {
    // Dado o detalhe CONFIRMED nesta aba e a outra aba já tendo cancelado
    const confirmed = appointment();
    const cancelled = appointment({
      status: 'CANCELLED',
      cancelledBy: 'DENTIST',
      cancelReason: 'DENTIST',
      closedAt: clinicLocalToIso('2026-11-05', '10:00'),
      allowedActions: [],
    });
    let detailReads = 0;
    routeFetch({
      [`GET ${DETAIL_PATH}`]: () => jsonResponse(200, detailReads++ === 0 ? confirmed : cancelled),
      'POST /appointments/preview': previewHandler,
      [`PATCH ${DETAIL_PATH}/schedule`]: () =>
        jsonResponse(409, {
          statusCode: 409,
          error: 'Conflict',
          code: 'INVALID_STATE',
          message: 'estado inválido',
          details: { currentStatus: 'CANCELLED' },
        }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentDetail appointmentId={ID} procedures={PROCEDURES} />);
    const section = await detailLoaded();
    expect(section.querySelector('[data-field="status"]')).toHaveTextContent('Confirmado');

    // Quando tenta mover nesta aba (o "Salvar" só habilita depois da prévia)
    await user.click(screen.getByRole('button', { name: 'Remarcar' }));
    const form = await screen.findByRole('form', { name: 'Remarcar agendamento' }, WAIT);
    const save = within(form).getByRole('button', { name: 'Salvar' });
    await waitFor(() => expect(save).toBeEnabled(), WAIT);
    await user.click(save);

    // Então a mensagem do INVALID_STATE aparece, a agenda atualiza e o detalhe é relido
    expect(
      await screen.findByText(
        'Esse agendamento mudou enquanto você editava. Atualize a agenda.',
        { exact: true },
        WAIT,
      ),
    ).toBeInTheDocument();
    await waitFor(
      () => expect(section.querySelector('[data-field="status"]')).toHaveTextContent('Cancelado'),
      WAIT,
    );
    expect(refresh).toHaveBeenCalled();
    expect(callsTo('PATCH', `${DETAIL_PATH}/schedule`)).toHaveLength(1);
    expect(callsTo('GET', DETAIL_PATH)).toHaveLength(2);
    // E o estado atual não oferece mais ação nenhuma
    expect(visibleActionButtons()).toEqual([]);
  });
});

describe('[RN-38] contato sem telefone editável', () => {
  // CA-2.21: Dado um agendamento já iniciado ou encerrado, quando ela tenta editar contato ou
  // observação, então 422 `ALREADY_STARTED` (já iniciado) ou 409 `INVALID_STATE` (encerrado)
  // **(decisão de design)**. Dado o corpo da edição com campo `phone`, então 400
  // (`forbidNonWhitelisted`).
  // (Camada W de apoio: a tela nem oferece o telefone como campo; o 400 é da API.)
  it('[CA-2.21] o formulário "Editar contato" não tem campo de telefone; o telefone aparece como texto', async () => {
    // Dado o detalhe de um CONFIRMED futuro
    renderDetail(appointment());
    await detailLoaded();
    const user = userEvent.setup({ delay: null });

    // Quando abre "Editar contato"
    await user.click(screen.getByRole('button', { name: 'Editar contato' }));
    const form = await screen.findByRole('form', { name: 'Editar contato' }, WAIT);

    // Então os campos editáveis são nome, e-mail e observação, e nenhum deles é o telefone
    expect(form.querySelector('[name="phone"]')).toBeNull();
    expect(within(form).queryByRole('textbox', { name: 'Telefone' })).toBeNull();
    expect(within(form).getByLabelText('Nome')).toHaveValue('Maria');
    expect(within(form).getByLabelText('E-mail')).toHaveValue('maria@x.com');
    expect(within(form).getByLabelText('Observação')).toBeInTheDocument();
    expect(form.querySelector('[data-field="phone"]')).toHaveTextContent('+5511988887777');
  });
});

describe('[RN-37] avisar o paciente só quando há e-mail', () => {
  // RN-37: Em marcação direta, remarcação e cancelamento pela dentista, a tela tem "avisar
  // paciente por e-mail" marcado por padrão (só aparece se houver e-mail).
  it('remarcar e cancelar sem contactEmail: sem o checkbox "Avisar paciente por e-mail"', async () => {
    // Dado um CONFIRMED futuro sem e-mail
    renderDetail(appointment({ contactEmail: null, patient: { id: 'p1', name: 'Maria', phone: '+5511988887777', email: null } }));
    await detailLoaded();
    const user = userEvent.setup({ delay: null });

    // Quando abre a remarcação
    await user.click(screen.getByRole('button', { name: 'Remarcar' }));
    const form = await screen.findByRole('form', { name: 'Remarcar agendamento' }, WAIT);
    // Então não há checkbox de aviso
    expect(within(form).queryByRole('checkbox', { name: 'Avisar paciente por e-mail' })).toBeNull();

    // Quando volta e abre o cancelamento
    await user.click(within(form).getByRole('button', { name: 'Voltar' }));
    await user.click(await screen.findByRole('button', { name: 'Cancelar agendamento' }, WAIT));
    await screen.findByRole('button', { name: 'Sim, cancelar' }, WAIT);
    // Então também não há checkbox de aviso
    expect(notifyBox()).toBeNull();
  });

  it('remarcar e cancelar com contactEmail: o checkbox aparece marcado', async () => {
    // Dado um CONFIRMED futuro com e-mail
    renderDetail(appointment());
    await detailLoaded();
    const user = userEvent.setup({ delay: null });

    // Quando abre a remarcação
    await user.click(screen.getByRole('button', { name: 'Remarcar' }));
    const form = await screen.findByRole('form', { name: 'Remarcar agendamento' }, WAIT);
    // Então o aviso aparece marcado
    expect(within(form).getByRole('checkbox', { name: 'Avisar paciente por e-mail' })).toBeChecked();

    // Quando volta e abre o cancelamento
    await user.click(within(form).getByRole('button', { name: 'Voltar' }));
    await user.click(await screen.findByRole('button', { name: 'Cancelar agendamento' }, WAIT));
    await screen.findByRole('button', { name: 'Sim, cancelar' }, WAIT);
    // Então o aviso também aparece marcado
    expect(notifyBox()).toBeChecked();
  });
});
