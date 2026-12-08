import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { REJECTION_MESSAGE_MAX } from '@sistema-agendamento/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiError,
  bodiesTo,
  DETAIL_PATH,
  json,
  pendingDto,
  routeFetch,
  WAIT,
  type Handler,
} from '@/components/pending/pending-test-support';
import { PENDING_LABELS, PENDING_TEXTS } from '@/components/pending/pending-texts';
import { messageFor } from '@/lib/api-errors';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { RejectDialog } from './reject-dialog';

// Camada W. Tarefa 9 da fatia 3: diálogo de recusa (RN-21).
vi.setConfig({ testTimeout: 15_000 });

const fetchMock = vi.fn();
const REJECT = `${DETAIL_PATH}/reject`;
const rejected = pendingDto({ status: 'REJECTED', allowedActions: [] });

function setup(reject: Handler = () => json(200, rejected)) {
  routeFetch(fetchMock, { [`POST ${REJECT}`]: reject });
  const props = { onOpenChange: vi.fn(), onDone: vi.fn(), onInvalidState: vi.fn() };
  render(<RejectDialog appointment={pendingDto()} open {...props} />);
  return { ...props, user: userEvent.setup({ delay: null }) };
}

const dialog = () => screen.getByRole('dialog', { name: PENDING_LABELS.rejectDialog });
const message = () => within(dialog()).getByLabelText(PENDING_LABELS.rejectionMessage);
const date = () => within(dialog()).getByLabelText(PENDING_LABELS.suggestedDate);
const time = () => within(dialog()).getByLabelText(PENDING_LABELS.suggestedTime);
const confirm = () =>
  within(dialog()).getByRole('button', { name: PENDING_LABELS.confirmReject });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-21] recusar com justificativa e sugestão opcionais', () => {
  // CA-3.12: Dado um `PENDING`, quando ela recusa sem texto, então `REJECTED`, `closedAt`
  // preenchido, e o horário aparece de novo na disponibilidade pública.
  it('[CA-3.12] sem texto: POST /reject com corpo vazio, fecha e entrega o agendamento', async () => {
    const { user, onDone, onOpenChange } = setup();
    await user.click(confirm());
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(rejected), WAIT);
    expect(bodiesTo(fetchMock, 'POST', REJECT)).toEqual([{}]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  // CA-3.27: Dado um `PENDING`, quando ela recusa com justificativa "Agenda cheia nesse dia" e
  // sugestão quarta 11/11 09:00, então `REJECTED` com `rejectionMessage` e `suggestedStartAt`
  // gravados; a disponibilidade de 11/11 09:00 continua livre para qualquer um; sugestão no
  // passado → 422; justificativa com 501 caracteres → 400.
  it('[CA-3.27] envia a justificativa e o instante sugerido no fuso da clínica; avisa que não reserva', async () => {
    const { user, onDone } = setup();
    expect(dialog()).toHaveTextContent(PENDING_TEXTS.suggestionNotReserved);
    expect(date()).toHaveAttribute('type', 'date');
    expect(time()).toHaveAttribute('type', 'time');

    await user.type(message(), 'Agenda cheia nesse dia');
    fireEvent.change(date(), { target: { value: '2026-11-11' } });
    fireEvent.change(time(), { target: { value: '09:00' } });
    await user.click(confirm());

    await waitFor(() => expect(onDone).toHaveBeenCalled(), WAIT);
    expect(bodiesTo(fetchMock, 'POST', REJECT)).toEqual([
      {
        rejectionMessage: 'Agenda cheia nesse dia',
        suggestedStartAt: clinicLocalToIso('2026-11-11', '09:00'),
      },
    ]);
  });

  it.each([
    ['só a data', '2026-11-11', ''],
    ['só a hora', '', '09:00'],
  ])('[CA-3.27] sugestão incompleta (%s): avisa e não envia', async (_what, d, t) => {
    const { user, onDone } = setup();
    if (d) fireEvent.change(date(), { target: { value: d } });
    if (t) fireEvent.change(time(), { target: { value: t } });
    await user.click(confirm());

    expect(
      await screen.findByText(PENDING_TEXTS.incompleteSuggestion, undefined, WAIT),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('[CA-3.27] sugestão no passado (422 START_IN_PAST): a mensagem fica no diálogo', async () => {
    const { user, onDone, onOpenChange, onInvalidState } = setup(() =>
      apiError(422, 'START_IN_PAST'),
    );
    fireEvent.change(date(), { target: { value: '2020-01-06' } });
    fireEvent.change(time(), { target: { value: '09:00' } });
    await user.click(confirm());

    expect(
      await screen.findByText(messageFor('START_IN_PAST'), undefined, WAIT),
    ).toBeInTheDocument();
    expect(dialog()).toHaveTextContent(messageFor('START_IN_PAST'));
    expect(onDone).not.toHaveBeenCalled();
    expect(onInvalidState).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('[CA-3.27] a justificativa não passa de 500 caracteres', async () => {
    const { user, onDone } = setup();
    expect(message()).toHaveAttribute('maxlength', String(REJECTION_MESSAGE_MAX));

    await user.click(message());
    await user.paste('a'.repeat(501));
    expect(message()).toHaveValue('a'.repeat(500));
    await user.click(confirm());

    await waitFor(() => expect(onDone).toHaveBeenCalled(), WAIT);
    expect(bodiesTo(fetchMock, 'POST', REJECT)).toEqual([{ rejectionMessage: 'a'.repeat(500) }]);
  });
});

describe('[RN-26] recusar depois do prazo', () => {
  it('[CA-3.12] 409 APPROVAL_EXPIRED: fecha e entrega a mensagem a quem hospeda', async () => {
    const { user, onDone, onOpenChange, onInvalidState } = setup(() =>
      apiError(409, 'APPROVAL_EXPIRED', { currentStatus: 'PENDING' }),
    );
    await user.click(confirm());
    await waitFor(
      () => expect(onInvalidState).toHaveBeenCalledWith(messageFor('APPROVAL_EXPIRED')),
      WAIT,
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onDone).not.toHaveBeenCalled();
  });
});
