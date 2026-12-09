import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { REJECT_BATCH_MAX, type PendingAppointmentDto } from '@sistema-agendamento/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PATIENT_DIFFERS_LABEL } from '@/components/appointments/appointment-detail';
import { DEFAULT_ERROR_MESSAGE } from '@/lib/api-errors';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { PendingList } from './pending-list';
import { apiError, bodiesTo, json, listItem, routeFetch, WAIT, whenOf } from './pending-test-support';
import { PENDING_LABELS, PENDING_TEXTS } from './pending-texts';

// Camada W. Tarefa 9 da fatia 3: lista de pedidos e recusa em lote.
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.setConfig({ testTimeout: 30_000 });

const fetchMock = vi.fn();
const BATCH = '/appointments/reject-batch';
const NOW = clinicLocalToIso('2026-11-08', '04:00');

const ANA = listItem(1, { contactName: 'Ana', procedureName: 'Limpeza', serviceId: 's1' });
const BIA = listItem(2, {
  contactName: 'Bia',
  startAt: clinicLocalToIso('2026-11-09', '10:00'),
  endAt: clinicLocalToIso('2026-11-09', '10:30'),
  deadline: { kind: 'EXPIRES', at: clinicLocalToIso('2026-11-09', '08:00') },
  differs: { name: true, email: false },
});
const CAIO = listItem(3, {
  contactName: 'Caio',
  startAt: clinicLocalToIso('2026-11-10', '09:00'),
  endAt: clinicLocalToIso('2026-11-10', '09:30'),
});

const list = () => screen.getByRole('list', { name: PENDING_LABELS.list });
const select = (item: PendingAppointmentDto) =>
  screen.getByRole('checkbox', {
    name: PENDING_LABELS.selectRequest(item.contactName, whenOf(item)),
  });
const rejectSelected = () =>
  screen.getByRole('button', { name: PENDING_LABELS.rejectSelected });

beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-23] lista de pedidos pendentes', () => {
  // CA-3.22: Dado o painel, então pedidos pendentes aparecem em destaque com contador no menu,
  // ordenados por início, cada um com o prazo.
  it('[CA-3.22] na ordem recebida (por início), com link, nome, horário, procedimento e prazo', () => {
    render(<PendingList items={[ANA, BIA, CAIO]} now={NOW} />);

    const items = within(list()).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    for (const [index, item] of [ANA, BIA, CAIO].entries()) {
      const row = items[index];
      const link = within(row).getByRole('link', {
        name: PENDING_LABELS.openRequest(item.contactName, whenOf(item)),
      });
      expect(link).toHaveAttribute('href', `/dashboard/pedidos/${item.id}`);
      expect(row).toHaveTextContent(item.contactName);
      expect(row).toHaveTextContent(whenOf(item));
      expect(row).toHaveTextContent(item.procedureName ?? PENDING_TEXTS.noProcedure);
    }
    expect(items[0]).toHaveTextContent('cancela automaticamente em 5h');
    expect(items[1]).toHaveTextContent('pedido em cima da hora — expira às 08:00');
  });

  it('[CA-3.22] sem pedidos: mensagem de lista vazia', () => {
    render(<PendingList items={[]} now={NOW} />);
    expect(screen.getByText(PENDING_TEXTS.empty)).toBeInTheDocument();
  });
});

describe('[RN-15] aviso de divergência na lista', () => {
  // CA-3.7: ... e o painel mostra o aviso de divergência com opção de atualizar o cadastro.
  it('[CA-3.7] só o pedido com nome ou e-mail divergente leva o aviso', () => {
    const emailOnly = { ...CAIO, differs: { name: false, email: true } };
    render(<PendingList items={[ANA, BIA, emailOnly]} now={NOW} />);

    const [ana, bia, caio] = within(list()).getAllByRole('listitem');
    expect(within(ana).queryByText(PATIENT_DIFFERS_LABEL)).toBeNull();
    expect(within(bia).getByText(PATIENT_DIFFERS_LABEL)).toBeInTheDocument();
    expect(within(caio).getByText(PATIENT_DIFFERS_LABEL)).toBeInTheDocument();
  });
});

describe('[RN-21] recusa em lote', () => {
  async function openBatch(user: ReturnType<typeof userEvent.setup>) {
    await user.click(select(ANA));
    await user.click(select(CAIO));
    await user.click(rejectSelected());
    return screen.findByRole('dialog', { name: PENDING_LABELS.batchDialog(2) }, WAIT);
  }

  it('[CA-3.12] confirma e envia só os selecionados; mostra o total, limpa a seleção e atualiza', async () => {
    routeFetch(fetchMock, {
      [`POST ${BATCH}`]: () => json(200, { rejected: [ANA.id, CAIO.id], skipped: [] }),
    });
    const user = userEvent.setup({ delay: null });
    render(<PendingList items={[ANA, BIA, CAIO]} now={NOW} />);
    expect(rejectSelected()).toBeDisabled();

    const dialog = await openBatch(user);
    expect(dialog).toHaveTextContent(PENDING_TEXTS.batchDescription);
    expect(bodiesTo(fetchMock, 'POST', BATCH)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: PENDING_LABELS.confirmBatch }));

    expect(
      await screen.findByText(PENDING_TEXTS.batchRejected(2), { exact: false }, WAIT),
    ).toBeInTheDocument();
    expect(bodiesTo(fetchMock, 'POST', BATCH)).toEqual([{ ids: [ANA.id, CAIO.id] }]);
    expect(screen.queryByText(/não pud(e|eram)/)).toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    expect(refresh).toHaveBeenCalled();
    expect(select(ANA)).not.toBeChecked();
    expect(select(CAIO)).not.toBeChecked();
    expect(rejectSelected()).toBeDisabled();
  });

  it('[CA-3.12] com pulados: diz quantos foram recusados e quantos não puderam', async () => {
    routeFetch(fetchMock, {
      [`POST ${BATCH}`]: () =>
        json(200, { rejected: [ANA.id], skipped: [{ id: CAIO.id, code: 'APPROVAL_EXPIRED' }] }),
    });
    const user = userEvent.setup({ delay: null });
    render(<PendingList items={[ANA, BIA, CAIO]} now={NOW} />);

    const dialog = await openBatch(user);
    await user.click(within(dialog).getByRole('button', { name: PENDING_LABELS.confirmBatch }));

    expect(
      await screen.findByText(PENDING_TEXTS.batchRejected(1), { exact: false }, WAIT),
    ).toBeInTheDocument();
    expect(screen.getByText(PENDING_TEXTS.batchSkipped(1), { exact: false })).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it('[CA-3.12] "Voltar" não envia nada', async () => {
    const user = userEvent.setup({ delay: null });
    render(<PendingList items={[ANA, BIA, CAIO]} now={NOW} />);

    const dialog = await openBatch(user);
    await user.click(within(dialog).getByRole('button', { name: PENDING_LABELS.back }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[CA-3.12] erro da API: o diálogo continua aberto com a mensagem', async () => {
    routeFetch(fetchMock, { [`POST ${BATCH}`]: () => apiError(500, 'INTERNAL') });
    const user = userEvent.setup({ delay: null });
    render(<PendingList items={[ANA, BIA, CAIO]} now={NOW} />);

    const dialog = await openBatch(user);
    await user.click(within(dialog).getByRole('button', { name: PENDING_LABELS.confirmBatch }));

    expect(
      await within(dialog).findByText(DEFAULT_ERROR_MESSAGE, undefined, WAIT),
    ).toBeInTheDocument();
    expect(screen.queryByText(PENDING_TEXTS.batchRejected(2))).toBeNull();
  });

  it(`[CA-3.12] acima de ${REJECT_BATCH_MAX} selecionados: botão desabilitado e aviso`, () => {
    const many = Array.from({ length: REJECT_BATCH_MAX + 1 }, (_, i) => listItem(i + 1));
    render(<PendingList items={many} now={NOW} />);
    const boxes = within(list()).getAllByRole('checkbox');
    expect(boxes).toHaveLength(REJECT_BATCH_MAX + 1);

    for (const box of boxes.slice(0, REJECT_BATCH_MAX)) fireEvent.click(box);
    expect(rejectSelected()).toBeEnabled();
    expect(screen.queryByText(PENDING_TEXTS.tooManySelected(REJECT_BATCH_MAX))).toBeNull();

    fireEvent.click(boxes[REJECT_BATCH_MAX]);
    expect(rejectSelected()).toBeDisabled();
    expect(
      screen.getByText(PENDING_TEXTS.tooManySelected(REJECT_BATCH_MAX)),
    ).toBeInTheDocument();
  });
});
