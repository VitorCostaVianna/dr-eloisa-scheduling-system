import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AffectedAppointmentDto,
  CreateBlockRequest,
} from '@sistema-agendamento/shared-types';
import { messageFor } from '@/lib/api-errors';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { BlockPreviewDialog } from './block-preview-dialog';

// Camada W. Tarefa 12 da fatia 2 (prévia de bloqueio com "manter", RN-43).
// Timeout de 15 s: o primeiro render de diálogo a frio no jsdom passa dos 5 s sob carga
// (mesmo motivo dos testes de appointments/).
vi.setConfig({ testTimeout: 15_000 });

const fetchMock = vi.fn();
const WAIT = { timeout: 3000 };

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const REQUEST: CreateBlockRequest = {
  kind: 'PERIOD',
  startAt: clinicLocalToIso('2026-11-17', '13:30'),
  endAt: clinicLocalToIso('2026-11-17', '16:30'),
};

function appt(id: string, name: string, from: string, to: string): AffectedAppointmentDto {
  return {
    id,
    startAt: clinicLocalToIso('2026-11-17', from),
    endAt: clinicLocalToIso('2026-11-17', to),
    patientName: name,
    procedureName: null,
    status: 'CONFIRMED',
    hasEmail: false,
  };
}
const ap = {
  A: appt(A, 'Ana', '14:00', '14:30'),
  B: appt(B, 'Bruno', '15:00', '15:30'),
  C: appt(C, 'Carla', '16:00', '16:30'),
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setup(affected: AffectedAppointmentDto[] = [ap.A, ap.B, ap.C]) {
  const onClose = vi.fn();
  const onDone = vi.fn();
  render(
    <BlockPreviewDialog
      open
      request={REQUEST}
      affected={affected}
      onClose={onClose}
      onDone={onDone}
    />,
  );
  return { onClose, onDone, user: userEvent.setup() };
}

const rows = () => screen.getAllByRole('listitem');
const keepBox = (id: string) => {
  const row = document.querySelector<HTMLElement>(`li[data-appointment-id="${id}"]`);
  if (!row) throw new Error(`linha ${id} ausente`);
  return within(row).getByRole('checkbox', { name: 'Manter' });
};
const confirmButton = () => screen.getByRole('button', { name: 'Confirmar' });
/**
 * Botão do rodapé do diálogo. O `DialogContent` também tem um X com nome acessível "Fechar",
 * renderizado DEPOIS dos children: localizar pela posição pegaria o X (revisão I-2).
 */
const footerButton = (name: 'Fechar' | 'Confirmar') => {
  const footer = document.querySelector<HTMLElement>('[data-slot="dialog-footer"]');
  if (!footer) throw new Error('rodapé do diálogo ausente');
  return within(footer).getByRole('button', { name });
};
/** O X do canto do `DialogContent` (sr-only "Fechar"). */
const closeX = () => {
  const x = document.querySelector<HTMLElement>('[data-slot="dialog-close"]');
  if (!x) throw new Error('X do diálogo ausente');
  return x;
};

/** Os POST /blocks feitos (a prévia é outra rota e não conta). */
function blockPosts(): { body: unknown }[] {
  return (fetchMock.mock.calls as [string, RequestInit][])
    .filter(([url, init]) => new URL(url).pathname === '/blocks' && init?.method === 'POST')
    .map(([, init]) => ({ body: JSON.parse(init.body as string) }));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-43] prévia do bloqueio com "manter"', () => {
  // CA-2.11: Dado um bloqueio de 13:30 a 16:30 na terça que atinge A (14:00), B (15:00) e C
  // (16:00), todos `CONFIRMED`, quando a prévia é mostrada, então os três aparecem com um
  // checkbox "Manter" desmarcado; se ela marcar B e confirmar, A e C são cancelados e B
  // continua; se ela fechar a prévia sem confirmar, nada muda.
  // (Camada W: o corpo do POST /blocks; o cancelamento em si é da API, Tarefa 8.)
  it('[CA-2.11] três afetados: três "Manter" desmarcados; confirmar sem mexer manda affectedIds [A,B,C] e keepIds []', async () => {
    // Dado a prévia com A, B e C e a API aceitando o bloqueio
    fetchMock.mockResolvedValue(json(201, { id: 'blk1' }));
    const { user, onDone } = setup();

    // Então são três linhas, cada uma com "Manter" desmarcado
    expect(screen.getByText('Este bloqueio atinge 3 agendamento(s)')).toBeInTheDocument();
    expect(rows()).toHaveLength(3);
    for (const id of [A, B, C]) expect(keepBox(id)).not.toBeChecked();

    // Quando confirma sem marcar nada
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
    await user.click(confirmButton());

    // Então um único POST /blocks, cancelando todos
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
    expect(blockPosts()).toEqual([{ body: { ...REQUEST, affectedIds: [A, B, C], keepIds: [] } }]);
  });

  it('[CA-2.11] marcar B e confirmar manda keepIds [B] (affectedIds continua [A,B,C])', async () => {
    // Dado a prévia com A, B e C e a API aceitando o bloqueio
    fetchMock.mockResolvedValue(json(201, { id: 'blk1' }));
    const { user, onDone } = setup();

    // Quando marca B e confirma
    await user.click(keepBox(B));
    expect(keepBox(B)).toBeChecked();
    expect(keepBox(A)).not.toBeChecked();
    expect(keepBox(C)).not.toBeChecked();
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
    await user.click(confirmButton());

    // Então
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
    expect(blockPosts()).toEqual([{ body: { ...REQUEST, affectedIds: [A, B, C], keepIds: [B] } }]);
  });

  it('[CA-2.11] desmarcar de novo tira o id de keepIds', async () => {
    // Dado a prévia com B marcado e depois desmarcado
    fetchMock.mockResolvedValue(json(201, { id: 'blk1' }));
    const { user, onDone } = setup();
    await user.click(keepBox(B));
    await user.click(keepBox(B));
    expect(keepBox(B)).not.toBeChecked();

    // Quando confirma
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
    await user.click(confirmButton());

    // Então
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
    expect(blockPosts()).toEqual([{ body: { ...REQUEST, affectedIds: [A, B, C], keepIds: [] } }]);
  });

  it('[CA-2.11] fechar sem confirmar: nenhum POST /blocks, onClose chamado, onDone não', async () => {
    // Dado a prévia com B marcado
    const { user, onClose, onDone } = setup();
    await user.click(keepBox(B));

    // Quando fecha pelo "Fechar" do rodapé (não o X do canto)
    await user.click(footerButton('Fechar'));

    // Então nada foi enviado
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(blockPosts()).toEqual([]);
  });

  it('[CA-2.11] Esc também fecha sem nenhuma requisição', async () => {
    // Dado a prévia aberta
    const { user, onClose, onDone } = setup();

    // Quando aperta Esc
    await user.keyboard('{Escape}');

    // Então
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[W] o X do canto também fecha sem nenhuma requisição', async () => {
    // Dado a prévia aberta
    const { user, onClose, onDone } = setup();

    // Quando clica no X
    await user.click(closeX());

    // Então
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // CA-2.12: Dado que a prévia mostrou A e B e, enquanto ela decide, C é marcado dentro do
  // intervalo, quando ela confirma, então a API responde 409 `BLOCK_AFFECTED_CHANGED` com a
  // lista nova, o bloqueio não é criado e a prévia é atualizada para A, B e C.
  // (Camada W: troca da lista, mensagem, diálogo aberto, marcação preservada.)
  it('[CA-2.12] 409 BLOCK_AFFECTED_CHANGED com [A,B,C]: lista passa a ter C, mensagem aparece, diálogo segue aberto e B continua marcado', async () => {
    // Dado a prévia com A e B, B marcado, e a API respondendo 409 com A, B e C
    fetchMock.mockResolvedValueOnce(
      json(409, {
        statusCode: 409,
        error: 'Conflict',
        code: 'BLOCK_AFFECTED_CHANGED',
        message: 'x',
        details: { affected: [ap.A, ap.B, ap.C] },
      }),
    );
    const { user, onDone, onClose } = setup([ap.A, ap.B]);
    expect(rows()).toHaveLength(2);
    await user.click(keepBox(B));

    // Quando confirma
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
    await user.click(confirmButton());

    // Então a lista ganha C, a mensagem aparece e o diálogo não fechou
    await waitFor(() => expect(rows()).toHaveLength(3), WAIT);
    expect(screen.getByText('Este bloqueio atinge 3 agendamento(s)')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(messageFor('BLOCK_AFFECTED_CHANGED'));
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // E a marcação de B foi preservada; A e C (novo) seguem desmarcados
    expect(keepBox(B)).toBeChecked();
    expect(keepBox(A)).not.toBeChecked();
    expect(keepBox(C)).not.toBeChecked();
    expect(blockPosts()).toHaveLength(1);
  });

  it('[CA-2.12] depois do 409, confirmar de novo manda a lista nova com a marcação preservada', async () => {
    // Dado o 409 seguido de 201
    fetchMock
      .mockResolvedValueOnce(
        json(409, {
          statusCode: 409,
          error: 'Conflict',
          code: 'BLOCK_AFFECTED_CHANGED',
          message: 'x',
          details: { affected: [ap.A, ap.B, ap.C] },
        }),
      )
      .mockResolvedValueOnce(json(201, { id: 'blk1' }));
    const { user, onDone } = setup([ap.A, ap.B]);
    await user.click(keepBox(B));
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
    await user.click(confirmButton());
    await waitFor(() => expect(rows()).toHaveLength(3), WAIT);

    // Quando confirma a lista atualizada
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
    await user.click(confirmButton());

    // Então o segundo POST leva A, B e C, com B mantido
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
    expect(blockPosts().map((p) => p.body)).toEqual([
      { ...REQUEST, affectedIds: [A, B], keepIds: [B] },
      { ...REQUEST, affectedIds: [A, B, C], keepIds: [B] },
    ]);
  });

  it('[CA-2.12] 409 que tira um afetado da lista descarta a marcação dele', async () => {
    // Dado B marcado e o 409 trazendo só A e C
    fetchMock
      .mockResolvedValueOnce(
        json(409, {
          statusCode: 409,
          error: 'Conflict',
          code: 'BLOCK_AFFECTED_CHANGED',
          message: 'x',
          details: { affected: [ap.A, ap.C] },
        }),
      )
      .mockResolvedValueOnce(json(201, { id: 'blk1' }));
    const { user, onDone } = setup();
    await user.click(keepBox(B));
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
    await user.click(confirmButton());
    await waitFor(() => expect(rows()).toHaveLength(2), WAIT);

    // Quando confirma de novo
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
    await user.click(confirmButton());

    // Então keepIds não carrega o id que saiu da lista
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
    expect(blockPosts()[1].body).toEqual({ ...REQUEST, affectedIds: [A, C], keepIds: [] });
  });

  it('[W] com a requisição em voo "Confirmar" fica desabilitado e um segundo clique não manda outro POST', async () => {
    // Dado um POST /blocks que ainda não respondeu
    let resolvePost!: (res: Response) => void;
    fetchMock.mockImplementation(
      () => new Promise<Response>((resolve) => (resolvePost = resolve)),
    );
    const { user, onDone } = setup();
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);

    // Quando clica duas vezes em "Confirmar"
    await user.click(confirmButton());
    await waitFor(() => expect(confirmButton()).toBeDisabled(), WAIT);
    await user.click(confirmButton());

    // Então só um POST saiu
    expect(blockPosts()).toHaveLength(1);

    // E, respondida a requisição, o diálogo conclui uma vez
    resolvePost(json(201, { id: 'blk1' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
    expect(blockPosts()).toHaveLength(1);
  });

  it('[W] com o POST /blocks em voo, "Fechar" do rodapé, X e Esc não fecham; "Confirmar" desabilitado não manda outro POST', async () => {
    // Dado um POST /blocks segurado (promise ainda sem resposta)
    let resolvePost!: (res: Response) => void;
    fetchMock.mockImplementation(
      () => new Promise<Response>((resolve) => (resolvePost = resolve)),
    );
    const { user, onClose, onDone } = setup();
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
    await user.click(footerButton('Confirmar'));
    await waitFor(() => expect(footerButton('Confirmar')).toBeDisabled(), WAIT);

    // Então o "Fechar" do rodapé também está desabilitado
    expect(footerButton('Fechar')).toBeDisabled();

    // Quando tenta fechar pelo rodapé, pelo X e por Esc, e clica "Confirmar" de novo
    await user.click(footerButton('Fechar'));
    await user.click(closeX());
    await user.keyboard('{Escape}');
    await user.click(footerButton('Confirmar'));

    // Então o diálogo continua aberto, sem onClose e com um único POST
    expect(onClose).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(blockPosts()).toHaveLength(1);

    // E, respondida a requisição, conclui uma vez, sem ter fechado no meio
    resolvePost(json(201, { id: 'blk1' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), WAIT);
    expect(onClose).not.toHaveBeenCalled();
    expect(blockPosts()).toEqual([{ body: { ...REQUEST, affectedIds: [A, B, C], keepIds: [] } }]);
  });

  it('[W] 422 BLOCK_TOO_MANY_AFFECTED mostra a mensagem e o diálogo continua aberto', async () => {
    // Dado a API recusando por excesso de afetados
    fetchMock.mockResolvedValue(
      json(422, {
        statusCode: 422,
        error: 'Unprocessable Entity',
        code: 'BLOCK_TOO_MANY_AFFECTED',
        message: 'x',
      }),
    );
    const { user, onDone, onClose } = setup();

    // Quando confirma
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
    await user.click(confirmButton());

    // Então
    expect(await screen.findByRole('alert', {}, WAIT)).toHaveTextContent(
      messageFor('BLOCK_TOO_MANY_AFFECTED'),
    );
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(3);
    await waitFor(() => expect(confirmButton()).toBeEnabled(), WAIT);
  });

  it('[W] cada linha mostra horário, nome, "pendente" e "será avisado por e-mail" quando aplicável', () => {
    // Dado um afetado PENDING com e-mail e procedimento
    setup([
      { ...ap.A, status: 'PENDING', hasEmail: true, procedureName: 'Limpeza' },
      ap.B,
    ]);

    // Então a linha de A traz tudo; a de B não traz os avisos
    const rowA = document.querySelector<HTMLElement>(`li[data-appointment-id="${A}"]`)!;
    expect(rowA).toHaveTextContent('14:00');
    expect(rowA).toHaveTextContent('14:30');
    expect(rowA).toHaveTextContent('Ana');
    expect(rowA).toHaveTextContent('Limpeza');
    expect(rowA).toHaveTextContent('pendente');
    expect(rowA).toHaveTextContent('será avisado por e-mail');
    const rowB = document.querySelector<HTMLElement>(`li[data-appointment-id="${B}"]`)!;
    expect(rowB).toHaveTextContent('Bruno');
    expect(rowB).not.toHaveTextContent('pendente');
    expect(rowB).not.toHaveTextContent('será avisado por e-mail');
  });
});
