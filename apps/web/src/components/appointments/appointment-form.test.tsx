import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AppointmentPreviewResponse,
  ConflictDto,
  ProcedureDto,
  SlotWarningDto,
} from '@sistema-agendamento/shared-types';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { AppointmentDialog } from './appointment-dialog';
import { AppointmentForm } from './appointment-form';

// Camada W. Tarefa 10 da fatia 2: diálogo de marcação direta, com `apiFetch` sobre `fetch` mockado.
// Prévia com debounce de ~300 ms (relógio real): as esperas usam timeout de 3 s.

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

// Digitação sem atraso entre teclas (`delay: null`). Sozinho, cada teste leva ≤ 1,6 s, mas na
// suíte do escopo (arquivos em paralelo) os primeiros testes do arquivo passaram dos 5 s padrão
// (render a frio + jsdom carregado). O timeout maior só absorve isso: cada espera do teste tem
// teto próprio de 3 s (WAIT), então lentidão do componente continua reprovando.
vi.setConfig({ testTimeout: 15_000 });

const fetchMock = vi.fn();
const WAIT = { timeout: 3000 };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PROCEDURES: ProcedureDto[] = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Limpeza', durationMinutes: 30, active: true },
  { id: '22222222-2222-4222-8222-222222222222', name: 'Canal', durationMinutes: 60, active: true },
];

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

/** Corpos enviados a "MÉTODO /caminho", na ordem. */
function bodiesTo(method: string, path: string): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([url, init]) => (init?.method ?? 'GET') === method && new URL(url).pathname === path)
    .map(([, init]) => JSON.parse(init.body as string));
}

function urlsTo(path: string): string[] {
  return fetchMock.mock.calls
    .map(([url]) => url as string)
    .filter((url) => new URL(url).pathname === path);
}

/** Prévia que ecoa o intervalo pedido, com os avisos/conflitos dados. */
function previewHandler(warnings: SlotWarningDto[] = [], conflicts: ConflictDto[] = []): Handler {
  return (body) => {
    const { startAt, durationMinutes } = body as { startAt: string; durationMinutes: number };
    const endAt = new Date(Date.parse(startAt) + durationMinutes * 60_000).toISOString();
    const res: AppointmentPreviewResponse = { startAt, endAt, warnings, conflicts };
    return jsonResponse(200, res);
  };
}

const noPatient: Handler = () => jsonResponse(200, { patient: null });
const created: Handler = () => jsonResponse(201, { id: 'new-appt', status: 'CONFIRMED' });

/** Campos nativos de data/hora/número: fireEvent.change independe do suporte do jsdom à digitação. */
function setField(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function fillContact(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  phone: string,
) {
  await user.type(screen.getByLabelText('Telefone'), phone);
  await user.type(screen.getByLabelText('Nome'), name); // sair do telefone dispara a busca
}

const saveButton = () => screen.getByRole('button', { name: 'Salvar' });

/** "Salvar" só libera quando a prévia do intervalo atual chega (achado I-2): espera antes de clicar. */
async function saveEnabled(): Promise<HTMLElement> {
  await waitFor(() => expect(saveButton()).toBeEnabled(), WAIT);
  return saveButton();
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

describe('[RN-34] encaixe na tela', () => {
  // CA-2.5: Dado segunda 09/11, quando ela marca às 11:30 (almoço), às 07:00, às 17:30, num
  // sábado, em 20/11 (feriado) ou dentro de um bloqueio, então é aceito (encaixe, RN-34) e a
  // tela mostrou o aviso correspondente antes de salvar.
  const cases: { when: string; date: string; time: string; warning: SlotWarningDto; text: string }[] = [
    {
      when: 'segunda 09/11 11:30 (almoço)',
      date: '2026-11-09',
      time: '11:30',
      warning: { kind: 'OUTSIDE_WORKING_HOURS' },
      text: 'Fora do horário de atendimento',
    },
    {
      when: 'segunda 09/11 07:00',
      date: '2026-11-09',
      time: '07:00',
      warning: { kind: 'OUTSIDE_WORKING_HOURS' },
      text: 'Fora do horário de atendimento',
    },
    {
      when: 'segunda 09/11 17:30',
      date: '2026-11-09',
      time: '17:30',
      warning: { kind: 'OUTSIDE_WORKING_HOURS' },
      text: 'Fora do horário de atendimento',
    },
    {
      when: 'sábado 14/11 10:00',
      date: '2026-11-14',
      time: '10:00',
      warning: { kind: 'OUTSIDE_WORKING_HOURS' },
      text: 'Fora do horário de atendimento',
    },
    {
      when: '20/11 (feriado) 09:00',
      date: '2026-11-20',
      time: '09:00',
      warning: { kind: 'HOLIDAY', holidayName: 'Consciência Negra' },
      text: 'Dia de feriado: Consciência Negra',
    },
    {
      when: 'segunda 09/11 14:00, dentro do bloqueio 13:30–15:00 "Curso"',
      date: '2026-11-09',
      time: '14:00',
      warning: {
        kind: 'IN_BLOCK',
        blockId: 'b1',
        reason: 'Curso',
        startAt: clinicLocalToIso('2026-11-09', '13:30'),
        endAt: clinicLocalToIso('2026-11-09', '15:00'),
      },
      text: 'Dentro do bloqueio das 13:30 às 15:00 — Curso',
    },
  ];

  it.each(cases)(
    '[CA-2.5] $when: "$text" aparece antes de salvar, Salvar habilitado, e o POST sai',
    async ({ date, time, warning, text }) => {
      // Dado a prévia devolvendo o aviso
      routeFetch({
        'POST /appointments/preview': previewHandler([warning]),
        'POST /patients/lookup': noPatient,
        'POST /appointments': created,
      });
      const onDone = vi.fn();
      const user = userEvent.setup({ delay: null });
      render(<AppointmentForm procedures={PROCEDURES} onDone={onDone} />);
      await fillContact(user, 'Maria', '(11) 98888-7777');

      // Quando escolhe data e hora
      setField('Data', date);
      setField('Hora', time);

      // Então o aviso aparece antes de clicar em "Salvar", que continua habilitado
      const warnings = await screen.findByRole('list', { name: 'Avisos do horário' }, WAIT);
      expect(warnings).toHaveTextContent(text);
      expect(screen.getByText(text, { exact: true })).toBeInTheDocument();
      expect(bodiesTo('POST', '/appointments')).toHaveLength(0);
      expect(saveButton()).toBeEnabled();

      // Quando salva
      await user.click(saveButton());

      // Então o POST /appointments sai com o horário escolhido (encaixe não bloqueia)
      await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
      const posts = bodiesTo('POST', '/appointments');
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({
        startAt: clinicLocalToIso(date, time),
        durationMinutes: 30,
        name: 'Maria',
      });
      expect(posts[0].idempotencyKey).toMatch(UUID_RE);
      expect(refresh).toHaveBeenCalledTimes(1);
    },
  );

  it('[W] a prévia é pedida com o instante no fuso da clínica e a duração do formulário', async () => {
    // Dado
    routeFetch({ 'POST /appointments/preview': previewHandler(), 'POST /patients/lookup': noPatient });
    render(<AppointmentForm procedures={PROCEDURES} />);
    // Quando
    setField('Data', '2026-11-09');
    setField('Hora', '11:30');
    setField('Duração (minutos)', '45');
    // Então a última prévia leva 11:30 local (14:30Z) e 45 min
    await waitFor(() => {
      const previews = bodiesTo('POST', '/appointments/preview');
      expect(previews.at(-1)).toMatchObject({
        startAt: clinicLocalToIso('2026-11-09', '11:30'),
        durationMinutes: 45,
      });
    }, WAIT);
  });
});

describe('[RN-33] nunca sobrepor, na tela', () => {
  const ana: ConflictDto = {
    id: 'a1',
    startAt: clinicLocalToIso('2026-11-09', '09:00'),
    endAt: clinicLocalToIso('2026-11-09', '10:00'),
    patientName: 'Ana',
    status: 'CONFIRMED',
  };

  // CA-2.3: Dado um `CONFIRMED` 09:00–10:00, quando ela marca outro 09:30–10:00, então 409
  // com o agendamento conflitante (horário e nome) e nada é criado.
  it('[CA-2.3] 409 APPOINTMENT_OVERLAP: "Conflita com Ana, 09:00–10:00" visível e o diálogo continua aberto', async () => {
    // Dado a prévia sem conflito (corrida) e a criação respondendo 409 com Ana 09:00–10:00
    routeFetch({
      'POST /appointments/preview': previewHandler(),
      'POST /patients/lookup': noPatient,
      'POST /appointments': () =>
        jsonResponse(409, {
          statusCode: 409,
          error: 'Conflict',
          code: 'APPOINTMENT_OVERLAP',
          message: 'conflito',
          details: { conflicts: [ana] },
        }),
    });
    const onOpenChange = vi.fn();
    const user = userEvent.setup({ delay: null });
    render(
      <AppointmentDialog
        open
        onOpenChange={onOpenChange}
        procedures={PROCEDURES}
        initial={{ date: '2026-11-09', time: '09:30' }}
      />,
    );
    await fillContact(user, 'Bruno', '(11) 97777-6666');

    // Quando salva 09:30–10:00
    await user.click(await saveEnabled());

    // Então o conflito aparece e o diálogo continua aberto
    const conflicts = await screen.findByRole('list', { name: 'Conflitos' }, WAIT);
    expect(conflicts).toHaveTextContent('Conflita com Ana, 09:00–10:00');
    expect(screen.getByText('Conflita com Ana, 09:00–10:00', { exact: true })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Novo agendamento' })).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(bodiesTo('POST', '/appointments')).toHaveLength(1);
  });

  it('[W] prévia com conflito: mostra "Conflita com Ana, 09:00–10:00" e "Salvar" fica desabilitado', async () => {
    // Dado a prévia devolvendo Ana 09:00–10:00
    routeFetch({
      'POST /appointments/preview': previewHandler([], [ana]),
      'POST /patients/lookup': noPatient,
      'POST /appointments': created,
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={PROCEDURES} />);
    await fillContact(user, 'Bruno', '(11) 97777-6666');
    // Quando escolhe 09:30
    setField('Data', '2026-11-09');
    setField('Hora', '09:30');
    // Então
    expect(
      await screen.findByText('Conflita com Ana, 09:00–10:00', { exact: true }, WAIT),
    ).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });
});

describe('[RN-17] idempotência da marcação direta na tela', () => {
  // CA-2.16: Dado uma marcação direta enviada duas vezes com a mesma `idempotencyKey`
  // (duplo clique), então existe um só agendamento e as duas respostas são iguais; sem
  // `idempotencyKey`, 400; mesma chave com outro horário, 422.
  it('[CA-2.16] duplo clique em "Salvar": no máximo dois POST, com a mesma idempotencyKey; "Salvar" desabilitado em voo', async () => {
    // Dado a criação demorando a responder
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    routeFetch({
      'POST /appointments/preview': previewHandler(),
      'POST /patients/lookup': noPatient,
      'POST /appointments': async () => {
        await gate;
        return jsonResponse(201, { id: 'new-appt', status: 'CONFIRMED' });
      },
    });
    const onDone = vi.fn();
    const user = userEvent.setup({ delay: null });
    render(
      <AppointmentForm
        procedures={PROCEDURES}
        initialDate="2026-11-09"
        initialTime="10:00"
        onDone={onDone}
      />,
    );
    await fillContact(user, 'Maria', '(11) 98888-7777');

    // Quando, com a prévia já de volta ("Salvar" liberado), clica duas vezes seguidas
    await saveEnabled();
    fireEvent.click(saveButton());
    fireEvent.click(saveButton());

    // Então sai ao menos um POST e, enquanto está em voo, "Salvar" fica desabilitado
    await waitFor(() => expect(bodiesTo('POST', '/appointments').length).toBeGreaterThanOrEqual(1), WAIT);
    await waitFor(() => expect(saveButton()).toBeDisabled(), WAIT);
    release();
    await waitFor(() => expect(onDone).toHaveBeenCalled(), WAIT);

    // E no máximo dois, todos com a mesma chave
    const posts = bodiesTo('POST', '/appointments');
    expect(posts.length).toBeLessThanOrEqual(2);
    expect(posts[0].idempotencyKey).toMatch(UUID_RE);
    expect(new Set(posts.map((p) => p.idempotencyKey)).size).toBe(1);
  });

  it('[CA-2.16] depois de um erro: reenviar sem mudar nada repete a chave; mudar um campo gera chave nova', async () => {
    // Dado a criação falhando sempre
    routeFetch({
      'POST /appointments/preview': previewHandler(),
      'POST /patients/lookup': noPatient,
      'POST /appointments': () => jsonResponse(500, {}),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={PROCEDURES} initialDate="2026-11-09" initialTime="10:00" />);
    await fillContact(user, 'Maria', '(11) 98888-7777');

    // Quando envia, falha e reenvia sem mudar nada
    await user.click(await saveEnabled());
    await waitFor(() => expect(bodiesTo('POST', '/appointments')).toHaveLength(1), WAIT);
    expect(await screen.findByRole('alert', {}, WAIT)).toBeInTheDocument();
    await waitFor(() => expect(saveButton()).toBeEnabled(), WAIT);
    await user.click(await saveEnabled());
    await waitFor(() => expect(bodiesTo('POST', '/appointments')).toHaveLength(2), WAIT);

    // Então a chave é a mesma
    const [first, second] = bodiesTo('POST', '/appointments');
    expect(first.idempotencyKey).toMatch(UUID_RE);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);

    // Quando muda o nome e envia de novo
    await waitFor(() => expect(saveButton()).toBeEnabled(), WAIT);
    await user.type(screen.getByLabelText('Nome'), ' Souza');
    await user.click(await saveEnabled());
    await waitFor(() => expect(bodiesTo('POST', '/appointments')).toHaveLength(3), WAIT);

    // Então a chave é nova
    const third = bodiesTo('POST', '/appointments')[2];
    expect(third.name).toBe('Maria Souza');
    expect(third.idempotencyKey).toMatch(UUID_RE);
    expect(third.idempotencyKey).not.toBe(first.idempotencyKey);
  });
});

describe('[RN-30] marcação direta: paciente pelo telefone', () => {
  // CA-2.2: Dado um paciente com telefone `+5511988887777`, quando a dentista digita
  // `11988887777` numa nova marcação, então o sistema encontra o paciente existente e não
  // cria outro.
  it('[CA-2.2] blur no telefone 11988887777: acha o paciente e preenche nome e e-mail', async () => {
    // Dado o lookup devolvendo o paciente +5511988887777
    routeFetch({
      'POST /appointments/preview': previewHandler(),
      'POST /patients/lookup': () =>
        jsonResponse(200, {
          patient: {
            id: 'p1',
            name: 'Maria Souza',
            phone: '+5511988887777',
            email: 'maria@example.com',
          },
        }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={PROCEDURES} />);

    // Quando digita 11988887777 e sai do campo
    await user.type(screen.getByLabelText('Telefone'), '11988887777');
    await user.tab();

    // Então a busca vai no corpo (telefone nunca na URL) e o form é preenchido
    expect(await screen.findByText('Paciente já cadastrado: Maria Souza', {}, WAIT)).toBeInTheDocument();
    expect(bodiesTo('POST', '/patients/lookup')).toEqual([{ phone: '11988887777' }]);
    for (const url of urlsTo('/patients/lookup')) expect(url).not.toMatch(/988887777/);
    expect(screen.getByLabelText('Nome')).toHaveValue('Maria Souza');
    expect(screen.getByLabelText('E-mail')).toHaveValue('maria@example.com');
  });

  it('[W] paciente achado não sobrescreve nome já digitado; e-mail vazio é preenchido', async () => {
    // Dado o nome já digitado
    routeFetch({
      'POST /appointments/preview': previewHandler(),
      'POST /patients/lookup': () =>
        jsonResponse(200, {
          patient: { id: 'p1', name: 'Maria Souza', phone: '+5511988887777', email: 'maria@example.com' },
        }),
    });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={PROCEDURES} />);
    await user.type(screen.getByLabelText('Nome'), 'Mariazinha');
    // Quando
    await user.type(screen.getByLabelText('Telefone'), '11988887777');
    await user.tab();
    // Então
    expect(await screen.findByText('Paciente já cadastrado: Maria Souza', {}, WAIT)).toBeInTheDocument();
    expect(screen.getByLabelText('Nome')).toHaveValue('Mariazinha');
    expect(screen.getByLabelText('E-mail')).toHaveValue('maria@example.com');
  });

  it('[W] telefone sem cadastro: nada é preenchido nem anunciado', async () => {
    routeFetch({ 'POST /appointments/preview': previewHandler(), 'POST /patients/lookup': noPatient });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={PROCEDURES} />);
    await user.type(screen.getByLabelText('Telefone'), '11988887777');
    await user.tab();
    await waitFor(() => expect(bodiesTo('POST', '/patients/lookup')).toHaveLength(1), WAIT);
    expect(screen.queryByText(/Paciente já cadastrado/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Nome')).toHaveValue('');
  });

  it('[W] procedimento pré-preenche a duração; "Sem procedimento" volta a 30', async () => {
    routeFetch({ 'POST /appointments/preview': previewHandler(), 'POST /patients/lookup': noPatient });
    const user = userEvent.setup({ delay: null });
    render(<AppointmentForm procedures={PROCEDURES} />);
    await user.click(screen.getByRole('combobox', { name: 'Procedimento' }));
    await user.click(await screen.findByRole('option', { name: 'Canal (60 min)' }));
    expect(screen.getByLabelText('Duração (minutos)')).toHaveValue(60);
    await user.click(screen.getByRole('combobox', { name: 'Procedimento' }));
    await user.click(await screen.findByRole('option', { name: 'Sem procedimento' }));
    expect(screen.getByLabelText('Duração (minutos)')).toHaveValue(30);
  });
});

describe('[RN-37] avisar o paciente por e-mail', () => {
  const notify = () => screen.queryByRole('checkbox', { name: 'Avisar paciente por e-mail' });

  it('[W] sem e-mail não há checkbox; ao digitar e-mail aparece marcado; desmarcado envia notifyPatient: false', async () => {
    // Dado o formulário sem e-mail
    routeFetch({
      'POST /appointments/preview': previewHandler(),
      'POST /patients/lookup': noPatient,
      'POST /appointments': created,
    });
    const onDone = vi.fn();
    const user = userEvent.setup({ delay: null });
    render(
      <AppointmentForm procedures={PROCEDURES} initialDate="2026-11-09" initialTime="10:00" onDone={onDone} />,
    );
    await fillContact(user, 'Maria', '(11) 98888-7777');
    // Então não há checkbox
    expect(notify()).not.toBeInTheDocument();

    // Quando digita o e-mail
    await user.type(screen.getByLabelText('E-mail'), 'maria@example.com');
    // Então aparece, marcado por padrão
    expect(notify()).toBeInTheDocument();
    expect(notify()).toBeChecked();

    // Quando desmarca e salva
    await user.click(notify()!);
    expect(notify()).not.toBeChecked();
    await user.click(await saveEnabled());

    // Então o corpo leva notifyPatient: false
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
    const [body] = bodiesTo('POST', '/appointments');
    expect(body).toMatchObject({ email: 'maria@example.com', notifyPatient: false });
  });

  it('[W] com e-mail e sem tocar no checkbox, envia notifyPatient: true', async () => {
    routeFetch({
      'POST /appointments/preview': previewHandler(),
      'POST /patients/lookup': noPatient,
      'POST /appointments': created,
    });
    const onDone = vi.fn();
    const user = userEvent.setup({ delay: null });
    render(
      <AppointmentForm procedures={PROCEDURES} initialDate="2026-11-09" initialTime="10:00" onDone={onDone} />,
    );
    await fillContact(user, 'Maria', '(11) 98888-7777');
    await user.type(screen.getByLabelText('E-mail'), 'maria@example.com');
    await user.click(await saveEnabled());
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
    expect(bodiesTo('POST', '/appointments')[0]).toMatchObject({ notifyPatient: true });
  });
});
