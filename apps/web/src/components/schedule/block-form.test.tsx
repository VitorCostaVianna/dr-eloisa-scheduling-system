import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BLOCK_REASON_MAX, blockFormSchema } from '@sistema-agendamento/shared-types';
import { messageFor } from '@/lib/api-errors';
import { BlockForm } from './block-form';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Campos de data/hora nativos: fireEvent.change independe do suporte do jsdom a digitação. */
function setField(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function pickMode(
  user: ReturnType<typeof userEvent.setup>,
  name: 'Dia(s) inteiro(s)' | 'Período',
) {
  await user.click(screen.getByRole('radio', { name }));
}

type Sent = { pathname: string; method: string | undefined; body: unknown };

function sentRequests(): Sent[] {
  return (fetchMock.mock.calls as [string, RequestInit][]).map(([url, init]) => ({
    pathname: new URL(url).pathname,
    method: init.method,
    body: JSON.parse(init.body as string),
  }));
}

/** O único POST /blocks (a prévia, POST /blocks/preview, é outra rota). */
function lastRequest(): Sent {
  const posts = sentRequests().filter((r) => r.pathname === '/blocks');
  expect(posts).toHaveLength(1);
  return posts[0];
}

/**
 * Tarefa 12 (RN-43): o envio passou a ser prévia -> confirmação. A prévia responde `affected`
 * (vazio por padrão: o POST /blocks sai direto) e o POST /blocks responde 201.
 */
function routeBlocks(affected: unknown[] = []) {
  fetchMock.mockImplementation(async (url: string) =>
    new URL(url).pathname === '/blocks/preview'
      ? jsonResponse(200, { startAt: '', endAt: '', affected })
      : jsonResponse(201, { id: 'b1' }),
  );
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

describe('[RN-42] blockFormSchema (shared-types)', () => {
  const fullDays = (fromDate: string, toDate: string, reason?: string) => ({
    kind: 'FULL_DAYS' as const,
    fromDate,
    toDate,
    reason,
  });
  const period = (startAt: string, endAt: string, reason?: string) => ({
    kind: 'PERIOD' as const,
    startAt,
    endAt,
    reason,
  });

  it('[W] dia inteiro aceita fromDate = toDate e fromDate < toDate', () => {
    expect(blockFormSchema.safeParse(fullDays('2026-11-16', '2026-11-16')).success).toBe(true);
    expect(blockFormSchema.safeParse(fullDays('2026-11-16', '2026-11-20')).success).toBe(true);
  });

  it('[W] dia inteiro recusa toDate < fromDate', () => {
    expect(blockFormSchema.safeParse(fullDays('2026-11-20', '2026-11-16')).success).toBe(false);
  });

  it('[W] período aceita fim > início', () => {
    expect(
      blockFormSchema.safeParse(period('2026-11-09T12:15:00.000Z', '2026-11-09T12:45:00.000Z'))
        .success,
    ).toBe(true);
  });

  it('[W] período recusa fim = início e fim < início', () => {
    expect(
      blockFormSchema.safeParse(period('2026-11-09T12:15:00.000Z', '2026-11-09T12:15:00.000Z'))
        .success,
    ).toBe(false);
    expect(
      blockFormSchema.safeParse(period('2026-11-09T12:45:00.000Z', '2026-11-09T12:15:00.000Z'))
        .success,
    ).toBe(false);
  });

  it('[W] motivo: aceita 200 caracteres e recusa 201 (nos dois modos)', () => {
    expect(BLOCK_REASON_MAX).toBe(200);
    const ok = 'a'.repeat(BLOCK_REASON_MAX);
    const long = 'a'.repeat(BLOCK_REASON_MAX + 1);
    expect(blockFormSchema.safeParse(fullDays('2026-11-16', '2026-11-16', ok)).success).toBe(true);
    expect(blockFormSchema.safeParse(fullDays('2026-11-16', '2026-11-16', long)).success).toBe(
      false,
    );
    const s = '2026-11-09T12:15:00.000Z';
    const e = '2026-11-09T12:45:00.000Z';
    expect(blockFormSchema.safeParse(period(s, e, ok)).success).toBe(true);
    expect(blockFormSchema.safeParse(period(s, e, long)).success).toBe(false);
  });
});

describe('[RN-42] BlockForm - dia(s) inteiro(s)', () => {
  it('[W] tem os modos "Dia(s) inteiro(s)" e "Período", os campos de cada um e "Criar bloqueio"', async () => {
    // Dado o formulário
    const user = userEvent.setup();
    render(<BlockForm />);
    // Então
    expect(screen.getByRole('radio', { name: 'Dia(s) inteiro(s)' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Período' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Criar bloqueio' })).toBeInTheDocument();
    await pickMode(user, 'Dia(s) inteiro(s)');
    expect(screen.getByLabelText('De')).toBeInTheDocument();
    expect(screen.getByLabelText('Até')).toBeInTheDocument();
    await pickMode(user, 'Período');
    expect(screen.getByLabelText('Data')).toBeInTheDocument();
    expect(screen.getByLabelText('Início')).toBeInTheDocument();
    expect(screen.getByLabelText('Fim')).toBeInTheDocument();
    expect(screen.getByLabelText('Motivo')).toBeInTheDocument();
  });

  it('[W] "Até" anterior a "De" não chama a API e mostra o erro', async () => {
    // Dado de 20/11 até 16/11
    const user = userEvent.setup();
    render(<BlockForm />);
    await pickMode(user, 'Dia(s) inteiro(s)');
    setField('De', '2026-11-20');
    setField('Até', '2026-11-16');
    // Quando envia
    await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
    // Então
    expect(
      await screen.findByText('A data final não pode ser anterior à inicial.'),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[W] 16/11 a 20/11 envia POST /blocks { kind: FULL_DAYS, fromDate, toDate } sem motivo', async () => {
    // Dado a prévia sem afetados e a API respondendo 201
    routeBlocks();
    const onDone = vi.fn();
    const user = userEvent.setup();
    render(<BlockForm onDone={onDone} />);
    await pickMode(user, 'Dia(s) inteiro(s)');
    setField('De', '2026-11-16');
    setField('Até', '2026-11-20');
    // Quando envia
    await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
    // Então
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(2); // prévia + POST /blocks
    expect(lastRequest()).toEqual({
      pathname: '/blocks',
      method: 'POST',
      body: {
        kind: 'FULL_DAYS',
        fromDate: '2026-11-16',
        toDate: '2026-11-20',
        affectedIds: [],
        keepIds: [],
      },
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('[W] um único dia (De = Até) é aceito e o motivo vai aparado', async () => {
    // Dado a prévia sem afetados e a API respondendo 201
    routeBlocks();
    const user = userEvent.setup();
    render(<BlockForm />);
    await pickMode(user, 'Dia(s) inteiro(s)');
    setField('De', '2026-11-16');
    setField('Até', '2026-11-16');
    await user.type(screen.getByLabelText('Motivo'), '  Congresso  ');
    // Quando envia
    await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
    // Então
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(lastRequest().body).toEqual({
      kind: 'FULL_DAYS',
      fromDate: '2026-11-16',
      toDate: '2026-11-16',
      reason: 'Congresso',
      affectedIds: [],
      keepIds: [],
    });
  });
});

describe('[RN-42] BlockForm - período', () => {
  async function fillPeriod(
    user: ReturnType<typeof userEvent.setup>,
    date: string,
    start: string,
    end: string,
  ) {
    await pickMode(user, 'Período');
    setField('Data', date);
    setField('Início', start);
    setField('Fim', end);
  }

  it('[W] 09/11 09:15–09:45 envia POST /blocks PERIOD com ISO UTC (Brasília = UTC-3)', async () => {
    // Dado a prévia sem afetados e a API respondendo 201
    routeBlocks();
    const user = userEvent.setup();
    render(<BlockForm />);
    await fillPeriod(user, '2026-11-09', '09:15', '09:45');
    // Quando envia
    await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
    // Então
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(lastRequest()).toEqual({
      pathname: '/blocks',
      method: 'POST',
      body: {
        kind: 'PERIOD',
        startAt: '2026-11-09T12:15:00.000Z',
        endAt: '2026-11-09T12:45:00.000Z',
        affectedIds: [],
        keepIds: [],
      },
    });
  });

  it('[W] fim igual ao início não chama a API e mostra o erro', async () => {
    // Dado início = fim = 09:15
    const user = userEvent.setup();
    render(<BlockForm />);
    await fillPeriod(user, '2026-11-09', '09:15', '09:15');
    // Quando envia
    await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
    // Então
    expect(
      await screen.findByText('O horário de fim deve ser depois do início.'),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[W] fim antes do início não chama a API e mostra o erro', async () => {
    // Dado início 09:45 e fim 09:15
    const user = userEvent.setup();
    render(<BlockForm />);
    await fillPeriod(user, '2026-11-09', '09:45', '09:15');
    // Quando envia
    await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
    // Então
    expect(
      await screen.findByText('O horário de fim deve ser depois do início.'),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[W] período sem data ou horários não chama a API', async () => {
    // Dado o modo período vazio
    const user = userEvent.setup();
    render(<BlockForm />);
    await pickMode(user, 'Período');
    // Quando envia
    await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
    // Então
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[W] erro da API (VALIDATION_FAILED) mostra messageFor e não faz refresh', async () => {
    // Dado a API respondendo 400
    fetchMock.mockResolvedValue(
      jsonResponse(400, {
        statusCode: 400,
        error: 'Bad Request',
        code: 'VALIDATION_FAILED',
        message: 'x',
      }),
    );
    const user = userEvent.setup();
    render(<BlockForm />);
    await fillPeriod(user, '2026-11-09', '09:15', '09:45');
    // Quando envia
    await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
    // Então
    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('VALIDATION_FAILED'));
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('[RN-43] BlockForm - prévia antes de criar', () => {
  const affected = [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      startAt: '2026-11-17T17:00:00.000Z',
      endAt: '2026-11-17T17:30:00.000Z',
      patientName: 'Ana',
      procedureName: null,
      status: 'CONFIRMED',
      hasEmail: false,
    },
  ];

  async function fillAndSubmit() {
    const user = userEvent.setup();
    render(<BlockForm />);
    await pickMode(user, 'Período');
    setField('Data', '2026-11-17');
    setField('Início', '13:30');
    setField('Fim', '16:30');
    await user.click(screen.getByRole('button', { name: 'Criar bloqueio' }));
    return user;
  }

  it('[W] "Criar bloqueio" pede primeiro POST /blocks/preview com o corpo do bloqueio', async () => {
    // Dado a prévia sem afetados
    routeBlocks();
    // Quando envia
    await fillAndSubmit();
    // Então a primeira requisição é a prévia, com o mesmo corpo do bloqueio
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(sentRequests()[0]).toEqual({
      pathname: '/blocks/preview',
      method: 'POST',
      body: {
        kind: 'PERIOD',
        startAt: '2026-11-17T16:30:00.000Z',
        endAt: '2026-11-17T19:30:00.000Z',
      },
    });
  });

  it('[W] prévia com afetados abre o diálogo e ainda não faz POST /blocks nem refresh', async () => {
    // Dado a prévia atingindo um agendamento
    routeBlocks(affected);
    // Quando envia
    await fillAndSubmit();
    // Então o diálogo da prévia abre
    expect(
      await screen.findByText('Este bloqueio atinge 1 agendamento(s)', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    // E só a prévia foi chamada
    expect(sentRequests().map((r) => r.pathname)).toEqual(['/blocks/preview']);
    expect(refresh).not.toHaveBeenCalled();
  }, 15_000);

  // CA-2.12: Dado a prévia de um bloqueio com A e B, quando um terceiro agendamento entra no
  // período (ou A é cancelado) antes da confirmação, então a confirmação enviando
  // `affectedIds = [A, B]` responde 409 com a lista atualizada, e nada é criado nem cancelado.
  // Variante (revisão I-1): a prévia veio vazia, o POST /blocks direto declara `affectedIds []`
  // e A entrou no período nesse meio-tempo. A tela deve mostrar quem foi atingido.
  it('[CA-2.12] prévia vazia + 409 BLOCK_AFFECTED_CHANGED com [A] no POST direto: abre o diálogo com A, "Manter" desmarcado e a mensagem; confirmar manda affectedIds [A], keepIds []', async () => {
    // Dado a prévia vazia, o 1º POST /blocks respondendo 409 com A e o 2º respondendo 201
    const A = affected[0].id;
    let blockPostsSoFar = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (new URL(url).pathname === '/blocks/preview') {
        return jsonResponse(200, { startAt: '', endAt: '', affected: [] });
      }
      blockPostsSoFar += 1;
      return blockPostsSoFar === 1
        ? jsonResponse(409, {
            statusCode: 409,
            error: 'Conflict',
            code: 'BLOCK_AFFECTED_CHANGED',
            message: 'x',
            details: { affected },
          })
        : jsonResponse(201, { id: 'b1' });
    });

    // Quando envia o bloqueio de 13:30 a 16:30
    const user = await fillAndSubmit();

    // Então o diálogo abre listando só A, com "Manter" desmarcado e a mensagem do 409
    expect(
      await screen.findByText('Este bloqueio atinge 1 agendamento(s)', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    const dialog = screen.getByRole('dialog');
    const items = within(dialog).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveAttribute('data-appointment-id', A);
    expect(items[0]).toHaveTextContent('Ana');
    expect(within(items[0]).getByRole('checkbox', { name: 'Manter' })).not.toBeChecked();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      messageFor('BLOCK_AFFECTED_CHANGED'),
    );
    // E nada foi concluído ainda
    expect(refresh).not.toHaveBeenCalled();

    // Quando confirma sem marcar nada
    const confirm = within(dialog).getByRole('button', { name: 'Confirmar' });
    await waitFor(() => expect(confirm).toBeEnabled(), { timeout: 3000 });
    await user.click(confirm);

    // Então o 2º POST /blocks declara A como afetado e ninguém mantido
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const body = { kind: 'PERIOD', startAt: '2026-11-17T16:30:00.000Z', endAt: '2026-11-17T19:30:00.000Z' };
    expect(sentRequests()).toEqual([
      { pathname: '/blocks/preview', method: 'POST', body },
      { pathname: '/blocks', method: 'POST', body: { ...body, affectedIds: [], keepIds: [] } },
      { pathname: '/blocks', method: 'POST', body: { ...body, affectedIds: [A], keepIds: [] } },
    ]);
  }, 15_000);
});
