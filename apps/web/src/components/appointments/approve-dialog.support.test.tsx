import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bodiesTo,
  DETAIL_PATH,
  json,
  pendingDto,
  routeFetch,
  WAIT,
} from '@/components/pending/pending-test-support';
import { PENDING_LABELS } from '@/components/pending/pending-texts';
import { ApproveDialog } from './approve-dialog';
import { INVALID_DURATION } from './appointment-form';

const fetchMock = vi.fn();
const APPROVE = `${DETAIL_PATH}/approve`;

function setup() {
  routeFetch(fetchMock, { [`POST ${APPROVE}`]: () => json(200, pendingDto()) });
  const onDone = vi.fn();
  render(
    <ApproveDialog
      // Procedimento desativado depois do pedido: não está na lista de ativos.
      appointment={pendingDto({ serviceId: 'inativo', procedureName: 'Clareamento' })}
      procedures={[]}
      open
      onOpenChange={vi.fn()}
      onDone={onDone}
      onInvalidState={vi.fn()}
    />,
  );
  return { onDone, user: userEvent.setup({ delay: null }) };
}

const confirm = () => screen.getByRole('button', { name: PENDING_LABELS.confirmApprove });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('diálogo de aprovação', () => {
  it('mantém o procedimento desativado visível e não envia serviceId', async () => {
    const { user, onDone } = setup();
    expect(
      screen.getByRole('combobox', { name: PENDING_LABELS.procedure }),
    ).toHaveTextContent('Clareamento');
    await user.click(confirm());
    await waitFor(() => expect(onDone).toHaveBeenCalled(), WAIT);
    expect(bodiesTo(fetchMock, 'POST', APPROVE)).toEqual([{ durationMinutes: 30 }]);
  });

  it('duração fora do passo de 15 não é enviada', async () => {
    const { user } = setup();
    const duration = screen.getByLabelText(PENDING_LABELS.duration);
    await user.clear(duration);
    await user.type(duration, '40');
    await user.click(confirm());
    expect(screen.getByText(INVALID_DURATION)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
