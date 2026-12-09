import { act, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { publicBookingFormSchema, type PublicProcedureDto } from '@sistema-agendamento/shared-types';
import { DEFAULT_ERROR_MESSAGE, messageFor } from '@/lib/api-errors';
import { addDays, clinicLocalToIso, formatClinicDate, formatClinicTime } from '@/lib/clinic-time';
import { BOOKING_FIELD_MESSAGES, BOOKING_TEXTS, BookingWidget } from './booking-widget';
import type { TurnstileWidgetProps } from './turnstile-widget';

// Camada W. Tarefa 7 da fatia 3: widget do pedido público (/agendar).
// Costuras: o módulo do Turnstile é trocado; o fetch global é o único acesso à API
// (via publicFetch); só o `Date` é falso.

const captcha = vi.hoisted(() => ({
  auto: true,
  issued: 0,
  expire: () => {},
}));

vi.mock('./turnstile-widget', () => ({
  TURNSTILE_LABEL: 'Verificação anti-robô',
  TurnstileWidget: function FakeTurnstile({ onToken, onExpire, resetSignal }: TurnstileWidgetProps) {
    useEffect(() => {
      captcha.expire = onExpire;
    });
    // Como o widget real: um token por montagem e por incremento de resetSignal.
    useEffect(() => {
      if (captcha.auto) onToken(`captcha-${(captcha.issued += 1)}`);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [resetSignal]);
    return <div role="group" aria-label="Verificação anti-robô" />;
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const TODAY = '2026-11-06'; // sexta
const MONDAY = '2026-11-09';
const TUESDAY = '2026-11-10';
// CA-1.1: segunda 09/11 com 60 min.
const STARTS_60 = ['08:00', '08:30', '09:00', '09:30', '10:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00'];
// Grade de 30 min da segunda (RN-01, RN-02).
const STARTS_30 = ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30'];

const LIMPEZA: PublicProcedureDto = {
  id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  name: 'Limpeza',
  durationMinutes: 60,
};
const TOKEN = 'Q2FuY2VsbGF0aW9uVG9rZW5EZVRlc3RlXzQzY2hhcnM';
const PERSON = { name: 'Maria Silva', phone: '(31) 98888-7777', email: 'maria@example.com' };
const FIELD_LABELS = ['Nome', 'Telefone', 'E-mail', 'Observação (opcional)'];

const fetchMock = vi.fn();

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

type Booking = Record<string, unknown>;

const api = {
  /** Horários da segunda sem procedimento; a terça tem sempre só 09:00. */
  monday30: STARTS_30,
  empty: false,
  /** Se definido, responde a disponibilidade no lugar do padrão. */
  availability: null as null | (() => Promise<Response>),
  /** Respostas do POST, na ordem; esgotadas, vem o 201. */
  posts: [] as ((body: Booking) => Response | Promise<Response>)[],
};

function availabilityFor(url: URL): Response {
  const from = url.searchParams.get('from')!;
  const to = url.searchParams.get('to')!;
  const with60 = url.searchParams.get('serviceId') === LIMPEZA.id;
  const days: { date: string; starts: string[] }[] = [];
  for (let date = from; date <= to && days.length < 40; date = addDays(date, 1)) {
    let times: string[] = [];
    if (!api.empty && date === MONDAY) times = with60 ? STARTS_60 : api.monday30;
    if (!api.empty && date === TUESDAY) times = ['09:00'];
    days.push({ date, starts: times.map((t) => clinicLocalToIso(date, t)) });
  }
  return jsonResponse(200, { timeZone: 'America/Sao_Paulo', durationMinutes: with60 ? 60 : 30, days });
}

function created(body: Booking): Response {
  const startAt = body.startAt as string;
  return jsonResponse(201, {
    id: 'a1',
    status: 'PENDING',
    startAt,
    endAt: new Date(Date.parse(startAt) + 60 * 60_000).toISOString(),
    cancellationToken: TOKEN,
  });
}

const calls = () => fetchMock.mock.calls as [string, RequestInit | undefined][];
const toUrl = (url: string) => new URL(url, 'http://api.test');
const availabilityCalls = () =>
  calls()
    .map(([url]) => toUrl(url))
    .filter((u) => u.pathname === '/public/availability');
const postedBodies = (): Booking[] =>
  calls()
    .filter(([url, init]) => init?.method === 'POST' && toUrl(url).pathname === '/public/appointments')
    .map(([, init]) => JSON.parse(init!.body as string) as Booking);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(clinicLocalToIso(TODAY, '12:00')));
  captcha.auto = true;
  captcha.issued = 0;
  api.monday30 = STARTS_30;
  api.empty = false;
  api.availability = null;
  api.posts = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const u = toUrl(url);
    if (u.pathname === '/public/availability') {
      return api.availability ? api.availability() : availabilityFor(u);
    }
    if (u.pathname === '/public/appointments' && init.method === 'POST') {
      const body = JSON.parse(init.body as string) as Booking;
      const next = api.posts.shift();
      return next ? next(body) : created(body);
    }
    return jsonResponse(404, { code: 'NOT_FOUND', message: u.pathname });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup() {
  const user = userEvent.setup();
  render(<BookingWidget procedures={[LIMPEZA]} />);
  return user;
}
type User = ReturnType<typeof userEvent.setup>;

async function pickDay(user: User, date: string) {
  const group = await screen.findByRole('group', { name: 'Dias com horário' });
  const button = await within(group).findByRole('button', { name: formatClinicDate(date) });
  if (button.getAttribute('aria-pressed') !== 'true') await user.click(button);
}

const shownTimes = () =>
  within(screen.getByRole('group', { name: 'Horários' }))
    .getAllByRole('button')
    .map((b) => b.textContent?.trim());

async function pickTime(user: User, date: string, time: string) {
  await pickDay(user, date);
  const group = await screen.findByRole('group', { name: 'Horários' });
  await user.click(await within(group).findByRole('button', { name: time }));
}

async function pickLimpeza(user: User) {
  await user.click(screen.getByRole('radio', { name: 'Limpeza (60 min)' }));
  await waitFor(() => expect(availabilityCalls().at(-1)?.searchParams.get('serviceId')).toBe(LIMPEZA.id));
}

const field = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement;
// fireEvent: troca o valor inteiro e não é cortado por maxLength (o caso dos 501 caracteres).
const setField = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

function fill(values: Partial<typeof PERSON> & { notes?: string } = {}) {
  const v = { ...PERSON, notes: '', ...values };
  setField('Nome', v.name);
  setField('Telefone', v.phone);
  setField('E-mail', v.email);
  setField('Observação (opcional)', v.notes);
}

const submitButton = () => screen.getByRole('button', { name: 'Enviar pedido' });
const successHeading = () => screen.findByRole('heading', { name: 'Pedido enviado' });
const honeypot = () => document.querySelector('input[name="website"]') as HTMLInputElement;
const alertsText = () => screen.queryAllByRole('alert').map((a) => a.textContent).join(' ');

async function readyForm(values: Parameters<typeof fill>[0] = {}, time = '10:00') {
  const user = setup();
  await pickTime(user, MONDAY, time);
  fill(values);
  return user;
}

/** Envia, espera o alerta e o botão voltar a aceitar envio. */
async function submitAndWaitError(user: User, text: string) {
  await user.click(submitButton());
  await waitFor(() => expect(alertsText()).toContain(text));
  await waitFor(() => expect(submitButton()).toBeEnabled());
}

describe('[RN-03] dias e horários conforme o procedimento', () => {
  // CA-3.1: Dado o site público, quando o paciente escolhe um procedimento de 60 min, então o
  // calendário mostra só os inícios da CA-1.1 (e equivalentes); trocando para "sem
  // procedimento", mostra a grade de 30 min.
  it('[CA-3.1] 60 min mostra só os inícios da CA-1.1; "Sem procedimento" volta à grade de 30 min', async () => {
    const user = setup();
    const group = screen.getByRole('radiogroup', { name: 'Procedimento' });
    expect(within(group).getByRole('radio', { name: 'Sem procedimento' })).toBeChecked();

    await pickLimpeza(user);
    await pickDay(user, MONDAY);
    await waitFor(() => expect(shownTimes()).toEqual(STARTS_60));

    await user.click(within(group).getByRole('radio', { name: 'Sem procedimento' }));
    await waitFor(() => expect(availabilityCalls().at(-1)?.searchParams.has('serviceId')).toBe(false));
    await pickDay(user, MONDAY);
    await waitFor(() => expect(shownTimes()).toEqual(STARTS_30));
  });

  it('[CA-3.1] pede a partir de hoje, no máximo 31 dias, e só lista dias com horário', async () => {
    const user = setup();
    await pickDay(user, MONDAY);

    const first = availabilityCalls()[0];
    expect(first.searchParams.get('from')).toBe(TODAY);
    expect(first.searchParams.get('to')! <= addDays(TODAY, 30)).toBe(true);
    expect(first.searchParams.has('serviceId')).toBe(false);
    const days = within(screen.getByRole('group', { name: 'Dias com horário' })).getAllByRole('button');
    expect(days.map((b) => b.textContent?.trim())).toEqual([formatClinicDate(MONDAY), formatClinicDate(TUESDAY)]);
    expect(days[0]).toHaveAttribute('aria-pressed', 'true');
    expect(days[1]).toHaveAttribute('aria-pressed', 'false');
  });

  it('[CA-3.1] mostra "Carregando horários…" enquanto a API não responde', async () => {
    const held = deferred<Response>();
    api.availability = () => held.promise;
    setup();

    const loading = await screen.findByText('Carregando horários…');
    expect(loading.closest('[role="status"]')).not.toBeNull();
  });

  it('[CA-3.1] sem nenhum horário, avisa', async () => {
    api.empty = true;
    setup();

    expect(await screen.findByText('Nenhum horário disponível nos próximos dias.')).toBeInTheDocument();
  });

  it('[CA-3.1] falha ao carregar: alerta e "Tentar de novo" recarrega', async () => {
    api.availability = async () => jsonResponse(500, {});
    const user = setup();
    expect(await screen.findByRole('alert')).toHaveTextContent(DEFAULT_ERROR_MESSAGE);

    api.availability = null;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));

    await pickDay(user, MONDAY);
    await waitFor(() => expect(shownTimes()).toEqual(STARTS_30));
  });
});

describe('[RN-12] envio do pedido', () => {
  // CA-3.2: Dado nome, telefone, e-mail válidos e um horário livre, quando envia, então existe
  // um `PENDING` com `source = PUBLIC`, `contactName`/`contactEmail` iguais ao digitado, token
  // de 43 caracteres base64url, e a tela de sucesso mostra o link `/cancelar#{token}` e diz
  // que o pedido aguarda aprovação. (Camada W: o corpo enviado e a tela.)
  it('[CA-3.2] envia o digitado e mostra "aguardando aprovação" com o link /cancelar#{token}', async () => {
    const user = setup();
    await pickLimpeza(user);
    await pickTime(user, MONDAY, '10:00');
    fill({ notes: 'Prefiro de manhã.' });

    await user.click(submitButton());

    expect(await successHeading()).toBeInTheDocument();
    expect(screen.getByText('Seu pedido está aguardando aprovação.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Link para cancelar o pedido' })).toHaveAttribute(
      'href',
      `/cancelar#${TOKEN}`,
    );
    expect(screen.queryByRole('button', { name: 'Enviar pedido' })).not.toBeInTheDocument();
    const bodies = postedBodies();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toEqual({
      idempotencyKey: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
      startAt: clinicLocalToIso(MONDAY, '10:00'),
      serviceId: LIMPEZA.id,
      ...PERSON,
      notes: 'Prefiro de manhã.',
      captchaToken: expect.stringMatching(/^captcha-\d+$/),
      website: '',
    });
    expect(formatClinicTime(bodies[0].startAt as string)).toBe('10:00');
  });

  it('[CA-3.2] sem procedimento e sem observação: o corpo passa no schema e não leva serviceId', async () => {
    const user = await readyForm();

    await user.click(submitButton());
    await successHeading();

    const [body] = postedBodies();
    expect(body).not.toHaveProperty('serviceId');
    expect(publicBookingFormSchema.strict().safeParse(body).success).toBe(true);
    expect(body.notes ?? '').toBe('');
  });

  it('[RN-11] nome e e-mail vão sem os espaços das bordas', async () => {
    const user = await readyForm({ name: '  Maria Silva  ', email: '  maria@example.com  ' });

    await user.click(submitButton());
    await successHeading();

    expect(postedBodies()[0]).toMatchObject({ name: 'Maria Silva', email: 'maria@example.com' });
  });

  it('[RN-17] envio duplo bloqueado: "Enviando…" desabilitado e um só POST', async () => {
    const held = deferred<Response>();
    api.posts = [() => held.promise];
    const user = await readyForm();
    const form = submitButton().closest('form');

    await user.click(submitButton());

    const sending = await screen.findByRole('button', { name: 'Enviando…' });
    expect(sending).toBeDisabled();
    await user.click(sending);
    if (form) fireEvent.submit(form);
    expect(postedBodies()).toHaveLength(1);

    await act(async () => held.resolve(created(postedBodies()[0])));
    await successHeading();
    expect(postedBodies()).toHaveLength(1);
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ['500 da API', () => jsonResponse(500, {})],
    ['queda de rede', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('[RN-17] %s: alerta; o retry sem mudar nada reusa a chave e leva captcha novo', async (_label, failure) => {
    api.posts = [failure];
    const user = await readyForm();
    await user.click(submitButton());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(submitButton()).toBeEnabled());
    expect(field('Nome')).toHaveValue(PERSON.name);

    await user.click(submitButton());
    await successHeading();

    const [first, second] = postedBodies();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.captchaToken).not.toBe(first.captchaToken);
    expect({ ...second, captchaToken: null }).toEqual({ ...first, captchaToken: null });
  });

  it.each([
    ['Nome', 'Maria Souza'],
    ['Telefone', '(31) 97777-6666'],
    ['E-mail', 'outra@example.com'],
    ['Observação (opcional)', 'Mudei a observação.'],
  ])('[RN-17] mudar o campo "%s" depois do erro gera chave nova', async (label, value) => {
    api.posts = [() => jsonResponse(500, {})];
    const user = await readyForm();
    await submitAndWaitError(user, DEFAULT_ERROR_MESSAGE);

    setField(label, value);
    await user.click(submitButton());
    await successHeading();

    const [first, second] = postedBodies();
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it('[RN-17] mudar o horário depois do erro gera chave nova', async () => {
    api.posts = [() => jsonResponse(500, {})];
    const user = await readyForm();
    await submitAndWaitError(user, DEFAULT_ERROR_MESSAGE);

    await pickTime(user, MONDAY, '14:00');
    fill();
    await waitFor(() => expect(submitButton()).toBeEnabled());
    await user.click(submitButton());
    await successHeading();

    const [first, second] = postedBodies();
    expect(second.startAt).toBe(clinicLocalToIso(MONDAY, '14:00'));
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it('[RN-19] 409 SLOT_UNAVAILABLE: avisa, recarrega os horários e o novo envio leva chave e captcha novos', async () => {
    api.posts = [
      () => {
        api.monday30 = STARTS_30.filter((t) => t !== '10:00');
        return jsonResponse(409, { code: 'SLOT_UNAVAILABLE', message: 'x' });
      },
    ];
    const user = await readyForm();
    const before = availabilityCalls().length;

    await user.click(submitButton());

    await waitFor(() => expect(availabilityCalls().length).toBeGreaterThan(before));
    await waitFor(() => expect(alertsText()).toContain(messageFor('SLOT_UNAVAILABLE')));
    await pickDay(user, MONDAY);
    await waitFor(() => expect(shownTimes()).toEqual(api.monday30));

    await pickTime(user, MONDAY, '10:30');
    fill();
    await waitFor(() => expect(submitButton()).toBeEnabled());
    await user.click(submitButton());
    await successHeading();
    const [first, second] = postedBodies();
    expect(second.startAt).toBe(clinicLocalToIso(MONDAY, '10:30'));
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(second.captchaToken).not.toBe(first.captchaToken);
  });

  it('[RN-18] BOOKING_NOT_ALLOWED mostra a message da API, com o telefone da clínica', async () => {
    const message =
      'Não foi possível concluir seu pedido pelo site. Entre em contato com a clínica pelo telefone (31) 3333-4444.';
    api.posts = [() => jsonResponse(422, { code: 'BOOKING_NOT_ALLOWED', message })];
    const user = await readyForm();

    await user.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('heading', { name: 'Pedido enviado' })).not.toBeInTheDocument();
  });

  it('[RN-16] nenhum dado pessoal na URL e toda chamada sem cookies', async () => {
    const hrefBefore = window.location.href;
    const user = await readyForm({ notes: 'segredo clinico' });

    await user.click(submitButton());
    await successHeading();

    expect(postedBodies()).toHaveLength(1);
    for (const [url, init] of calls()) {
      expect(decodeURIComponent(url)).not.toMatch(/maria|98888|segredo/i);
      expect(init?.credentials).toBe('omit');
    }
    expect(window.location.href).toBe(hrefBefore);
  });
});

describe('[RN-11] validação do formulário', () => {
  // CA-3.3: Dado o formulário sem e-mail, ou com e-mail inválido, ou nome com 1 caractere, ou
  // observação com 501 caracteres, então 400 e nada é criado. (Camada W: o campo é apontado e
  // nenhum pedido sai.)
  it.each<[string, Parameters<typeof fill>[0], string, string]>([
    ['sem e-mail', { email: '' }, 'E-mail', 'email'],
    ['e-mail inválido', { email: 'maria' }, 'E-mail', 'email'],
    ['nome com 1 caractere', { name: 'J' }, 'Nome', 'name'],
    ['nome com 1 caractere entre espaços', { name: '  J  ' }, 'Nome', 'name'],
    ['sem telefone', { phone: '' }, 'Telefone', 'phone'],
    ['observação com 501 caracteres', { notes: 'a'.repeat(501) }, 'Observação (opcional)', 'notes'],
  ])('[CA-3.3] %s: campo marcado com a mensagem e nada é enviado', async (_title, values, label, key) => {
    const user = await readyForm(values);
    expect(postedBodies()).toHaveLength(0);

    await user.click(submitButton());

    const message = BOOKING_FIELD_MESSAGES[key as keyof typeof BOOKING_FIELD_MESSAGES];
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(field(label)).toHaveAttribute('aria-invalid', 'true');
    for (const other of FIELD_LABELS.filter((l) => l !== label)) {
      expect(field(other)).not.toHaveAttribute('aria-invalid', 'true');
    }
    expect(postedBodies()).toHaveLength(0);
  });

  it('[CA-3.3] corrigido o campo, o pedido sai', async () => {
    const user = await readyForm({ email: 'maria' });
    await user.click(submitButton());
    await screen.findByText(BOOKING_FIELD_MESSAGES.email);

    setField('E-mail', PERSON.email);
    await user.click(submitButton());

    await successHeading();
    expect(postedBodies()).toHaveLength(1);
  });

  it('[RN-10] aviso de dados de saúde, link do aviso de privacidade e verificação anti-robô', async () => {
    await readyForm();

    expect(screen.getByText(BOOKING_TEXTS.healthNotice)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Aviso de privacidade' })).toHaveAttribute('href', '/privacidade');
    expect(screen.getByRole('group', { name: 'Verificação anti-robô' })).toBeInTheDocument();
  });
});

describe('[RN-17] captcha e honeypot', () => {
  // CA-3.23: Dado o envio sem token de captcha válido, ou com o campo honeypot preenchido,
  // então o pedido é recusado (o honeypot com resposta de sucesso falsa, sem criar nada).
  it('[CA-3.23] sem token de captcha: pede para aguardar e nada é enviado', async () => {
    captcha.auto = false;
    const user = await readyForm();

    await user.click(submitButton());

    expect(await screen.findByText(BOOKING_TEXTS.captchaPending)).toBeInTheDocument();
    expect(postedBodies()).toHaveLength(0);
  });

  it('[CA-3.23] token expirado não é enviado', async () => {
    const user = await readyForm();
    captcha.auto = false;
    act(() => captcha.expire());

    await user.click(submitButton());

    expect(await screen.findByText(BOOKING_TEXTS.captchaPending)).toBeInTheDocument();
    expect(postedBodies()).toHaveLength(0);
  });

  it('[CA-3.23] 422 CAPTCHA_FAILED: mensagem, sem tela de sucesso, e o retry leva token novo com a mesma chave', async () => {
    api.posts = [() => jsonResponse(422, { code: 'CAPTCHA_FAILED', message: 'x' })];
    const user = await readyForm();
    await submitAndWaitError(user, messageFor('CAPTCHA_FAILED'));
    expect(screen.queryByRole('heading', { name: 'Pedido enviado' })).not.toBeInTheDocument();

    await user.click(submitButton());
    await successHeading();

    const [first, second] = postedBodies();
    expect(second.captchaToken).not.toBe(first.captchaToken);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });

  it('[CA-3.23] honeypot "website" fora do teclado e do preenchimento automático, vazio no envio normal', async () => {
    const user = await readyForm();

    expect(honeypot()).not.toBeNull();
    expect(honeypot()).toHaveAttribute('tabindex', '-1');
    expect(honeypot()).toHaveAttribute('autocomplete', 'off');
    expect(honeypot()).toHaveValue('');

    await user.click(submitButton());
    await successHeading();
    expect(postedBodies()[0].website).toBe('');
  });

  it('[CA-3.23] honeypot preenchido vai para a API, e a tela é a de sucesso comum', async () => {
    const user = await readyForm();
    fireEvent.change(honeypot(), { target: { value: 'http://spam.example' } });

    await user.click(submitButton());

    await successHeading();
    expect(postedBodies()[0].website).toBe('http://spam.example');
    expect(screen.getByRole('link', { name: 'Link para cancelar o pedido' })).toHaveAttribute(
      'href',
      `/cancelar#${TOKEN}`,
    );
  });
});
