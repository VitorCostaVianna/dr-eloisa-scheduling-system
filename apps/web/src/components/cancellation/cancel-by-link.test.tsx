import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CancellationLookupResponse } from '@sistema-agendamento/shared-types';
import { messageFor } from '@/lib/api-errors';
import { clinicLocalToIso, formatClinicDate } from '@/lib/clinic-time';
import { CancelByLink } from './cancel-by-link';
import { CANCELLATION_LABELS, CANCELLATION_STATE_MESSAGES, CANCELLATION_TEXTS } from './cancellation-texts';

// Camada W. Tarefa 8 da fatia 3: /cancelar pelo link do paciente.
// Costuras: o fetch global é o único acesso à API (via publicFetch); só o `Date` é falso.
// O fetch falso responde na hora; a folga do findBy só cobre máquina carregada.
configure({ asyncUtilTimeout: 5_000 });

const TOKEN = 'Q2FuY2VsbGF0aW9uVG9rZW5EZVRlc3RlXzQzY2hhcnM';
const MONDAY = '2026-11-09';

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

type Reply = () => Response | Promise<Response>;

function appointment(over: Partial<CancellationLookupResponse> = {}): CancellationLookupResponse {
  return {
    startAt: clinicLocalToIso(MONDAY, '08:00'),
    endAt: clinicLocalToIso(MONDAY, '09:00'),
    procedureName: 'Limpeza',
    status: 'CONFIRMED',
    canCancel: true,
    ...over,
  };
}

const api = {
  /** O que o `lookup` devolve quando a fila `lookups` está vazia. */
  current: appointment(),
  lookups: [] as Reply[],
  confirms: [] as Reply[],
};

/** `confirm` que dá certo: o estado gravado passa a valer para um novo `lookup`. */
function cancels(cancelReason: 'PATIENT' | 'APPROVAL_TIMEOUT'): Response {
  api.current = { ...api.current, status: 'CANCELLED', cancelReason, canCancel: false };
  return jsonResponse(200, { status: 'CANCELLED', cancelReason });
}

const consoleCalls: unknown[][] = [];
const consoleProblems: unknown[][] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(clinicLocalToIso('2026-11-06', '12:00')));
  api.current = appointment();
  api.lookups = [];
  api.confirms = [];
  consoleCalls.length = 0;
  consoleProblems.length = 0;
  for (const method of ['log', 'info', 'debug', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(args);
      if (method === 'warn' || method === 'error') consoleProblems.push(args);
    });
  }
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, 'http://api.test').pathname;
    const token = init.method === 'POST' ? (JSON.parse(init.body as string) as { token: string }).token : null;
    if (path === '/public/cancellation/lookup' && token !== null) {
      const next = api.lookups.shift();
      if (next) return next();
      if (token !== TOKEN) return jsonResponse(404, { code: 'INVALID_LINK', message: 'x' });
      return jsonResponse(200, api.current);
    }
    if (path === '/public/cancellation/confirm' && token !== null) {
      const next = api.confirms.shift();
      return next ? next() : cancels('PATIENT');
    }
    return jsonResponse(404, { code: 'NOT_FOUND', message: path });
  });
  vi.stubGlobal('fetch', fetchMock);
  window.history.replaceState(null, '', '/cancelar');
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function open(fragment = `#${TOKEN}`) {
  window.history.replaceState(null, '', `/cancelar${fragment}`);
  const user = userEvent.setup();
  render(<CancelByLink />);
  return user;
}

const calls = () => fetchMock.mock.calls as [string, RequestInit][];
const callsTo = (route: 'lookup' | 'confirm') =>
  calls().filter(([url]) => new URL(url, 'http://api.test').pathname === `/public/cancellation/${route}`);

const shows = (text: string) => screen.findByText(text, { exact: false });
const cancelButton = () => screen.queryByRole('button', { name: CANCELLATION_LABELS.cancel });
const findCancelButton = () => screen.findByRole('button', { name: CANCELLATION_LABELS.cancel });
const retryButton = () => screen.findByRole('button', { name: CANCELLATION_LABELS.retry });
const pageText = () => (document.body.textContent ?? '').toLowerCase();

function expectSlot(date: string, time: string) {
  expect(pageText()).toContain(formatClinicDate(date).toLowerCase());
  expect(pageText()).toContain(time);
}

/** Só as frases de estado esperadas aparecem. */
function expectOnlyStates(...expected: string[]) {
  const shown = Object.values(CANCELLATION_STATE_MESSAGES).filter((m) => pageText().includes(m.toLowerCase()));
  expect(shown.sort()).toEqual([...expected].sort());
}

describe('[RN-51] abrir o link não cancela', () => {
  // CA-3.18: Dado o link de um `PENDING` (dentro do prazo) ou `CONFIRMED` futuro, quando o
  // paciente abre `/cancelar#{token}`, então vê data, hora, procedimento e um botão; nada muda
  // até clicar; clicando, `CANCELLED`, `cancelledBy = PATIENT`, e o horário volta a ficar livre.
  it.each([
    ['PENDING', CANCELLATION_STATE_MESSAGES.pending],
    ['CONFIRMED', CANCELLATION_STATE_MESSAGES.confirmed],
  ] as const)(
    '[CA-3.18] %s futuro: data, hora, procedimento e botão; abrir só faz o lookup',
    async (status, message) => {
      api.current = appointment({ status });
      open();

      expect(await findCancelButton()).toBeEnabled();
      await shows(message);
      expectSlot(MONDAY, '08:00');
      expect(pageText()).toContain('limpeza');
      expect(pageText()).toContain(CANCELLATION_TEXTS.timeZone.toLowerCase());
      expectOnlyStates(message);
      expect(callsTo('lookup')).toHaveLength(1);
      expect(callsTo('confirm')).toHaveLength(0);
      expect(calls()).toHaveLength(1);
    },
  );

  it('[CA-3.18] clicar manda um confirm e mostra "cancelado por você", sem botão', async () => {
    const user = open();
    await user.click(await findCancelButton());

    await shows(CANCELLATION_STATE_MESSAGES.cancelledByPatient);
    expectOnlyStates(CANCELLATION_STATE_MESSAGES.cancelledByPatient);
    expect(cancelButton()).not.toBeInTheDocument();
    expect(callsTo('confirm')).toHaveLength(1);
  });

  it('[CA-3.18] enquanto cancela: "Cancelando…" desabilitado e um só confirm', async () => {
    const held = deferred<Response>();
    api.confirms = [() => held.promise];
    const user = open();
    await user.click(await findCancelButton());

    const busy = await screen.findByRole('button', { name: CANCELLATION_LABELS.cancelling });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    expect(callsTo('confirm')).toHaveLength(1);

    await act(async () => held.resolve(cancels('PATIENT')));
    await shows(CANCELLATION_STATE_MESSAGES.cancelledByPatient);
    expect(callsTo('confirm')).toHaveLength(1);
  });

  it('[CA-3.18] enquanto o lookup não responde: "Carregando seu agendamento…" e nenhum botão', async () => {
    const held = deferred<Response>();
    api.lookups = [() => held.promise];
    open();

    await shows(CANCELLATION_TEXTS.loading);
    expect(cancelButton()).not.toBeInTheDocument();

    await act(async () => held.resolve(jsonResponse(200, api.current)));
    await findCancelButton();
    expect(screen.queryByText(CANCELLATION_TEXTS.loading)).not.toBeInTheDocument();
  });

  it('[CA-3.18] sem procedimento: mostra "Sem procedimento"', async () => {
    api.current = appointment({ procedureName: null });
    open();

    await findCancelButton();
    await shows(CANCELLATION_TEXTS.noProcedure);
  });

  describe('com o navegador em outro fuso', () => {
    const originalTz = process.env.TZ;
    afterEach(() => {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    });

    it.each(['UTC', 'Asia/Tokyo'])('[CA-3.18] %s: data e hora continuam as de Brasília', async (tz) => {
      process.env.TZ = tz;
      // 09/11 23:00 em Brasília já é 10/11 em UTC.
      api.current = appointment({
        startAt: clinicLocalToIso(MONDAY, '23:00'),
        endAt: clinicLocalToIso(MONDAY, '23:30'),
      });
      open();

      await findCancelButton();
      expectSlot(MONDAY, '23:00');
      expect(pageText()).not.toContain('10 de novembro');
      await shows(CANCELLATION_TEXTS.timeZone);
    });
  });
});

describe('[RN-50] depois de começar ou encerrado, o link só mostra o estado', () => {
  const S = CANCELLATION_STATE_MESSAGES;
  // CA-3.19: Dado o link de um agendamento que já começou, já cancelado, recusado ou expirado,
  // então a página mostra o estado e não oferece cancelar; o POST direto também recusa.
  // (O POST direto é da camada E.)
  it.each<[string, Partial<CancellationLookupResponse>, string[]]>([
    ['pendente já começado', { status: 'PENDING' }, [S.pending, S.alreadyStarted]],
    ['confirmado já começado', { status: 'CONFIRMED' }, [S.confirmed, S.alreadyStarted]],
    ['concluído', { status: 'COMPLETED' }, [S.completed]],
    ['falta', { status: 'NO_SHOW' }, [S.noShow]],
    ['recusado', { status: 'REJECTED' }, [S.rejected]],
    ['expirado', { status: 'EXPIRED' }, [S.expired]],
    ['cancelado pelo paciente', { status: 'CANCELLED', cancelReason: 'PATIENT' }, [S.cancelledByPatient]],
    ['cancelado pela dentista', { status: 'CANCELLED', cancelReason: 'DENTIST' }, [S.cancelledByClinic]],
    ['cancelado por bloqueio', { status: 'CANCELLED', cancelReason: 'BLOCK' }, [S.cancelledByClinic]],
    [
      'cancelado por falta de aprovação',
      { status: 'CANCELLED', cancelReason: 'APPROVAL_TIMEOUT' },
      [S.cancelledApprovalTimeout],
    ],
    ['cancelado sem motivo', { status: 'CANCELLED' }, [S.cancelled]],
  ])('[CA-3.19] %s: mostra o estado e não oferece cancelar', async (_label, state, messages) => {
    api.current = appointment({ ...state, canCancel: false });
    open();

    for (const message of messages) await shows(message);
    expectOnlyStates(...messages);
    expectSlot(MONDAY, '08:00');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(callsTo('lookup')).toHaveLength(1);
    expect(callsTo('confirm')).toHaveLength(0);
  });

  it.each<[string, Partial<CancellationLookupResponse>, string[]]>([
    ['a dentista cancelou antes', { status: 'CANCELLED', cancelReason: 'DENTIST' }, [S.cancelledByClinic]],
    ['o horário começou com a página aberta', { status: 'CONFIRMED' }, [S.confirmed, S.alreadyStarted]],
  ])('[CA-3.19] 409 INVALID_STATE no confirm (%s): novo lookup e o estado atual', async (_label, state, messages) => {
    api.confirms = [
      () => {
        api.current = appointment({ ...state, canCancel: false });
        return jsonResponse(409, { code: 'INVALID_STATE', message: 'x', details: { currentStatus: state.status } });
      },
    ];
    const user = open();
    await user.click(await findCancelButton());

    for (const message of messages) await shows(message);
    expectOnlyStates(...messages);
    expect(cancelButton()).not.toBeInTheDocument();
    expect(callsTo('lookup')).toHaveLength(2);
    expect(callsTo('confirm')).toHaveLength(1);
    // A frase do painel ("Atualize a agenda") não é para o paciente.
    expect(pageText()).not.toContain(messageFor('INVALID_STATE').toLowerCase());
  });
});

describe('[RN-54] pendente com prazo vencido', () => {
  // CA-3.28: Dado o pedido da CA-3.13 ainda `PENDING` no domingo 08/11 08:02 e o job sem ter
  // rodado: quando o paciente abre o link (`lookup`), então a página diz que o pedido foi
  // cancelado por falta de aprovação, sem botão, e o banco não muda; quando ele clica cancelar
  // numa página aberta antes das 08:00, então `CANCELLED` com `cancelledBy = SYSTEM`,
  // `cancelReason = APPROVAL_TIMEOUT`, e a página mostra a mesma mensagem.
  it('[CA-3.28] aberto domingo 08:02: "não aprovado a tempo", sem botão e só o lookup', async () => {
    vi.setSystemTime(new Date(clinicLocalToIso('2026-11-08', '08:02')));
    api.current = appointment({ status: 'CANCELLED', cancelReason: 'APPROVAL_TIMEOUT', canCancel: false });
    open();

    await shows(CANCELLATION_STATE_MESSAGES.cancelledApprovalTimeout);
    expectOnlyStates(CANCELLATION_STATE_MESSAGES.cancelledApprovalTimeout);
    expect(cancelButton()).not.toBeInTheDocument();
    expect(calls()).toHaveLength(1);
    expect(callsTo('lookup')).toHaveLength(1);
  });

  it('[CA-3.28] aberto antes das 08:00 e clicado depois: mostra "não aprovado a tempo", não "por você"', async () => {
    vi.setSystemTime(new Date(clinicLocalToIso('2026-11-08', '07:59')));
    api.current = appointment({ status: 'PENDING' });
    api.confirms = [() => cancels('APPROVAL_TIMEOUT')];
    const user = open();
    const button = await findCancelButton();

    vi.setSystemTime(new Date(clinicLocalToIso('2026-11-08', '08:02')));
    await user.click(button);

    await shows(CANCELLATION_STATE_MESSAGES.cancelledApprovalTimeout);
    expectOnlyStates(CANCELLATION_STATE_MESSAGES.cancelledApprovalTimeout);
    expect(cancelButton()).not.toBeInTheDocument();
    expect(callsTo('confirm')).toHaveLength(1);
  });
});

describe('[RN-51] o token vai só no corpo do POST', () => {
  it('[CA-3.21] lookup e confirm: corpo { token }, JSON, sem cookies, nada na URL, no storage ou no console', async () => {
    const user = open();
    await user.click(await findCancelButton());
    await shows(CANCELLATION_STATE_MESSAGES.cancelledByPatient);

    expect(callsTo('lookup').length).toBeGreaterThanOrEqual(1);
    expect(callsTo('confirm')).toHaveLength(1);
    for (const [url, init] of calls()) {
      expect(url).not.toContain(TOKEN);
      expect(new URL(url, 'http://api.test').search).toBe('');
      expect(init.method).toBe('POST');
      expect(init.credentials).toBe('omit');
      expect(new Headers(init.headers).get('Content-Type')).toContain('application/json');
      expect(JSON.parse(init.body as string)).toEqual({ token: TOKEN });
    }
    const stored = JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    expect(stored).not.toContain(TOKEN);
    expect(window.location.search).toBe('');
    expect(consoleCalls.map((args) => args.map(String).join(' ')).join('\n')).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });

  // CA-3.21: Dado a página de cancelamento, então ela não mostra telefone, e-mail nem
  // observação [...]. Mesmo que a resposta trouxesse campos a mais, a tela não os mostra.
  it('[CA-3.21] não mostra nome, telefone, e-mail nem observação e não carrega script', async () => {
    api.lookups = [
      () =>
        jsonResponse(200, {
          ...api.current,
          contactName: 'Maria Silva',
          phone: '+5531988887777',
          contactEmail: 'maria@example.com',
          notes: 'segredo clinico',
        }),
    ];
    open();
    await findCancelButton();

    expect(document.body.innerHTML).not.toMatch(/Maria|98888|example\.com|segredo/i);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(document.querySelectorAll('script, iframe')).toHaveLength(0);
  });
});

describe('[RN-50] link inválido (Foco 5)', () => {
  it.each([
    ['sem fragmento', ''],
    ['fragmento vazio', '#'],
  ])('[CA-3.18] %s: "link inválido", nenhuma requisição e nada no console', async (_label, fragment) => {
    open(fragment);

    await shows(CANCELLATION_TEXTS.invalidLink);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(calls()).toHaveLength(0);
    expect(consoleProblems).toEqual([]);
  });

  it.each([
    ['token cortado ao meio', `#${TOKEN.slice(0, 20)}`],
    ['escape de URL cortado', '#abc%E0%A4%'],
  ])('[CA-3.18] %s: "link inválido", sem token vazio e nada no console', async (_label, fragment) => {
    open(fragment);

    await shows(CANCELLATION_TEXTS.invalidLink);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(callsTo('confirm')).toHaveLength(0);
    for (const [, init] of calls()) {
      expect((JSON.parse(init.body as string) as { token: string }).token).not.toBe('');
    }
    expect(consoleProblems).toEqual([]);
  });

  it('[CA-3.19] 404 INVALID_LINK no confirm (link trocado com a página aberta): "link inválido", sem botão', async () => {
    api.confirms = [() => jsonResponse(404, { code: 'INVALID_LINK', message: 'x' })];
    const user = open();
    await user.click(await findCancelButton());

    await shows(CANCELLATION_TEXTS.invalidLink);
    expect(cancelButton()).not.toBeInTheDocument();
    expect(callsTo('confirm')).toHaveLength(1);
  });
});

describe('[RN-51] falhas da API', () => {
  it.each<[string, Reply]>([
    ['500', () => jsonResponse(500, {})],
    ['queda de rede', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('[CA-3.18] %s no lookup: aviso e "Tentar de novo" recarrega', async (_label, failure) => {
    api.lookups = [failure];
    const user = open();

    await shows(CANCELLATION_TEXTS.loadError);
    expect(pageText()).not.toContain(CANCELLATION_TEXTS.invalidLink.toLowerCase());
    expect(cancelButton()).not.toBeInTheDocument();

    await user.click(await retryButton());

    await findCancelButton();
    expectSlot(MONDAY, '08:00');
    expect(screen.queryByText(CANCELLATION_TEXTS.loadError, { exact: false })).not.toBeInTheDocument();
    expect(callsTo('lookup')).toHaveLength(2);
    expect(callsTo('confirm')).toHaveLength(0);
  });

  it.each<[string, Reply]>([
    ['500', () => jsonResponse(500, {})],
    ['queda de rede', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('[CA-3.18] %s no confirm: aviso, o botão volta e o segundo clique cancela', async (_label, failure) => {
    api.confirms = [failure];
    const user = open();
    await user.click(await findCancelButton());

    await shows(CANCELLATION_TEXTS.cancelError);
    expect(await findCancelButton()).toBeEnabled();
    expectOnlyStates(CANCELLATION_STATE_MESSAGES.confirmed);

    await user.click(await findCancelButton());

    await shows(CANCELLATION_STATE_MESSAGES.cancelledByPatient);
    expect(screen.queryByText(CANCELLATION_TEXTS.cancelError, { exact: false })).not.toBeInTheDocument();
    expect(callsTo('confirm')).toHaveLength(2);
  });

  it('[CA-3.18] 429 no lookup: "muitas tentativas", sem botão de cancelar e sem repetir sozinho', async () => {
    api.lookups = [() => jsonResponse(429, {})];
    open();

    await shows(CANCELLATION_TEXTS.tooManyRequests);
    expect(cancelButton()).not.toBeInTheDocument();
    expect(pageText()).not.toContain(CANCELLATION_TEXTS.invalidLink.toLowerCase());
    expect(calls()).toHaveLength(1);
  });

  it('[CA-3.18] 429 no confirm: "muitas tentativas" e o botão continua', async () => {
    api.confirms = [() => jsonResponse(429, {})];
    const user = open();
    await user.click(await findCancelButton());

    await shows(CANCELLATION_TEXTS.tooManyRequests);
    expect(await findCancelButton()).toBeEnabled();
    expect(callsTo('confirm')).toHaveLength(1);
  });
});
