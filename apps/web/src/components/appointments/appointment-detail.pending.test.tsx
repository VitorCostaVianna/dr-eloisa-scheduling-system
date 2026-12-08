import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiError,
  bodiesTo,
  DETAIL_PATH,
  ID,
  json,
  pendingDto,
  routeFetch,
  WAIT,
} from '@/components/pending/pending-test-support';
import { PENDING_LABELS } from '@/components/pending/pending-texts';
import { messageFor } from '@/lib/api-errors';
import { AppointmentDetail, PATIENT_DIFFERS_LABEL } from './appointment-detail';

// Camada W. Tarefa 9 da fatia 3: ações de PENDING no detalhe (agenda e /dashboard/pedidos/[id]).
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.setConfig({ testTimeout: 15_000 });

const fetchMock = vi.fn();
const PENDING_STATUS = 'Pendente de confirmação';
const actions = () => screen.getByRole('group', { name: 'Ações' });
const button = (name: string) => within(actions()).getByRole('button', { name });

async function loaded(): Promise<HTMLElement> {
  render(<AppointmentDetail appointmentId={ID} procedures={[]} />);
  const section = screen.getByRole('region', { name: 'Detalhe do agendamento' });
  await waitFor(() => expect(section.querySelector('[data-field="status"]')).not.toBeNull(), WAIT);
  return section;
}
const status = (section: HTMLElement) => section.querySelector('[data-field="status"]');

beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-20] ações do pedido no detalhe', () => {
  it('[CA-3.11] PENDING: "Aprovar", "Recusar" e "Editar contato", sem remarcar nem cancelar', async () => {
    routeFetch(fetchMock, { [`GET ${DETAIL_PATH}`]: () => json(200, pendingDto()) });
    await loaded();
    expect(button(PENDING_LABELS.approve)).toBeEnabled();
    expect(button(PENDING_LABELS.reject)).toBeEnabled();
    expect(button('Editar contato')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Remarcar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar agendamento' })).toBeNull();
  });

  it('[CA-3.11] sem APPROVE/REJECT em allowedActions, os botões não aparecem', async () => {
    routeFetch(fetchMock, {
      [`GET ${DETAIL_PATH}`]: () =>
        json(200, pendingDto({ status: 'CONFIRMED', allowedActions: ['EDIT_CONTACT'] })),
    });
    await loaded();
    expect(screen.queryByRole('button', { name: PENDING_LABELS.approve })).toBeNull();
    expect(screen.queryByRole('button', { name: PENDING_LABELS.reject })).toBeNull();
  });

  it('[CA-3.11] aprovar pelo detalhe: mostra "Confirmado" e atualiza a página', async () => {
    routeFetch(fetchMock, {
      [`GET ${DETAIL_PATH}`]: () => json(200, pendingDto()),
      [`POST ${DETAIL_PATH}/approve`]: () =>
        json(200, pendingDto({ status: 'CONFIRMED', allowedActions: [] })),
    });
    const section = await loaded();
    const user = userEvent.setup({ delay: null });

    await user.click(button(PENDING_LABELS.approve));
    const dialog = await screen.findByRole('dialog', { name: PENDING_LABELS.approveDialog }, WAIT);
    await user.click(within(dialog).getByRole('button', { name: PENDING_LABELS.confirmApprove }));

    await waitFor(() => expect(status(section)).toHaveTextContent('Confirmado'), WAIT);
    expect(refresh).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
  });

  it('[CA-3.12] recusar pelo detalhe: mostra "Recusado" e atualiza a página', async () => {
    routeFetch(fetchMock, {
      [`GET ${DETAIL_PATH}`]: () => json(200, pendingDto()),
      [`POST ${DETAIL_PATH}/reject`]: () =>
        json(200, pendingDto({ status: 'REJECTED', allowedActions: [] })),
    });
    const section = await loaded();
    const user = userEvent.setup({ delay: null });

    await user.click(button(PENDING_LABELS.reject));
    const dialog = await screen.findByRole('dialog', { name: PENDING_LABELS.rejectDialog }, WAIT);
    await user.click(within(dialog).getByRole('button', { name: PENDING_LABELS.confirmReject }));

    await waitFor(() => expect(status(section)).toHaveTextContent('Recusado'), WAIT);
    expect(refresh).toHaveBeenCalled();
  });
});

describe('[RN-26] prazo vencido ao decidir', () => {
  it('[CA-3.11] 409 APPROVAL_EXPIRED: mostra a mensagem e relê o detalhe', async () => {
    let reads = 0;
    routeFetch(fetchMock, {
      [`GET ${DETAIL_PATH}`]: () =>
        json(
          200,
          reads++ === 0 ? pendingDto() : pendingDto({ status: 'CANCELLED', allowedActions: [] }),
        ),
      [`POST ${DETAIL_PATH}/approve`]: () =>
        apiError(409, 'APPROVAL_EXPIRED', { currentStatus: 'PENDING' }),
    });
    const section = await loaded();
    const user = userEvent.setup({ delay: null });

    await user.click(button(PENDING_LABELS.approve));
    const dialog = await screen.findByRole('dialog', { name: PENDING_LABELS.approveDialog }, WAIT);
    await user.click(within(dialog).getByRole('button', { name: PENDING_LABELS.confirmApprove }));

    expect(
      await screen.findByText(messageFor('APPROVAL_EXPIRED'), undefined, WAIT),
    ).toBeInTheDocument();
    await waitFor(() => expect(status(section)).toHaveTextContent('Cancelado'), WAIT);
    expect(refresh).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
  });
});

describe('[RN-15] atualizar cadastro pelo detalhe', () => {
  // CA-3.7: ... e o painel mostra o aviso de divergência com opção de atualizar o cadastro.
  it('[CA-3.7] atualiza, relê o detalhe e o aviso some', async () => {
    const record = { id: 'p1', name: 'Maria Silva', phone: '+5511988887777', email: 'a@x.com' };
    const updated = { ...record, name: 'Mari', email: 'b@y.com' };
    let patched = false;
    routeFetch(fetchMock, {
      [`GET ${DETAIL_PATH}`]: () =>
        json(
          200,
          pendingDto({
            contactName: 'Mari',
            contactEmail: 'b@y.com',
            patient: patched ? updated : record,
            patientDiffers: { name: !patched, email: !patched },
          }),
        ),
      'PATCH /patients/p1': () => {
        patched = true;
        return json(200, updated);
      },
    });
    await loaded();
    expect(screen.getByText(PATIENT_DIFFERS_LABEL)).toBeInTheDocument();
    const user = userEvent.setup({ delay: null });

    await user.click(screen.getByRole('button', { name: PENDING_LABELS.updatePatient }));

    await waitFor(() => expect(screen.queryByText(PATIENT_DIFFERS_LABEL)).toBeNull(), WAIT);
    expect(screen.queryByRole('button', { name: PENDING_LABELS.updatePatient })).toBeNull();
    expect(bodiesTo(fetchMock, 'PATCH', '/patients/p1')).toEqual([
      { name: 'Mari', email: 'b@y.com' },
    ]);
    expect(refresh).toHaveBeenCalled();
  });
});

describe('[RN-38] editar contato de um pedido', () => {
  // CA-3.31: Dado um `PENDING`, quando a dentista edita `notes` e `contactEmail`, então
  // continua `PENDING`, com o mesmo prazo de 24h, e o token é rotacionado (RN-38).
  // (Camada W: continua pendente e as decisões seguem disponíveis; prazo e token são da API.)
  it('[CA-3.31] salvar observação e e-mail mantém "Pendente" com aprovar e recusar', async () => {
    routeFetch(fetchMock, {
      [`GET ${DETAIL_PATH}`]: () => json(200, pendingDto()),
      [`PATCH ${DETAIL_PATH}/contact`]: () =>
        json(200, pendingDto({ contactEmail: 'novo@x.com', notes: 'ligar antes' })),
    });
    const section = await loaded();
    const user = userEvent.setup({ delay: null });

    await user.click(button('Editar contato'));
    const form = await screen.findByRole('form', { name: 'Editar contato' }, WAIT);
    await user.clear(within(form).getByLabelText('E-mail'));
    await user.type(within(form).getByLabelText('E-mail'), 'novo@x.com');
    await user.type(within(form).getByLabelText('Observação'), 'ligar antes');
    await user.click(within(form).getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(status(section)).toHaveTextContent(PENDING_STATUS), WAIT);
    expect(bodiesTo(fetchMock, 'PATCH', `${DETAIL_PATH}/contact`)).toEqual([
      { contactEmail: 'novo@x.com', notes: 'ligar antes' },
    ]);
    expect(button(PENDING_LABELS.approve)).toBeEnabled();
    expect(button(PENDING_LABELS.reject)).toBeEnabled();
  });
});
