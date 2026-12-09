import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AppointmentDto, ProcedureDto } from '@sistema-agendamento/shared-types';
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
import { ApproveDialog } from './approve-dialog';

// Camada W. Tarefa 9 da fatia 3: diálogo de aprovação (RN-20).
vi.setConfig({ testTimeout: 15_000 });

const fetchMock = vi.fn();
const APPROVE = `${DETAIL_PATH}/approve`;
const PROCEDURES: ProcedureDto[] = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Limpeza', durationMinutes: 30, active: true },
  { id: '22222222-2222-4222-8222-222222222222', name: 'Canal', durationMinutes: 60, active: true },
];
const [LIMPEZA, CANAL] = PROCEDURES;

function setup(approve: Handler, dto: AppointmentDto = pendingDto()) {
  routeFetch(fetchMock, {
    [`POST ${APPROVE}`]: approve,
    // Se o diálogo pedir prévia, ela não acusa nada.
    'POST /appointments/preview': () =>
      json(200, { startAt: dto.startAt, endAt: dto.endAt, warnings: [], conflicts: [] }),
  });
  const props = { onOpenChange: vi.fn(), onDone: vi.fn(), onInvalidState: vi.fn() };
  render(<ApproveDialog appointment={dto} procedures={PROCEDURES} open {...props} />);
  return { ...props, user: userEvent.setup({ delay: null }) };
}

const confirmed = () => json(200, pendingDto({ status: 'CONFIRMED', allowedActions: [] }));
const dialog = () => screen.getByRole('dialog', { name: PENDING_LABELS.approveDialog });
const duration = () => within(dialog()).getByLabelText(PENDING_LABELS.duration);
const confirm = () =>
  within(dialog()).getByRole('button', { name: PENDING_LABELS.confirmApprove });

async function openProcedures(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(dialog()).getByRole('combobox', { name: PENDING_LABELS.procedure }));
  await screen.findByRole('option', { name: /Canal/ }, WAIT);
}

async function setDuration(user: ReturnType<typeof userEvent.setup>, value: string) {
  await user.clear(duration());
  await user.type(duration(), value);
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-20] aprovar escolhendo procedimento e duração', () => {
  // CA-3.11: Dado um pedido sem procedimento, quando a dentista aprova escolhendo um
  // procedimento de 60 min e o horário seguinte está livre, então `CONFIRMED`, `serviceId`
  // preenchido, `endAt = startAt + 60`, `confirmedAt` preenchido. Se o horário seguinte
  // estiver ocupado, 409 e o pedido continua `PENDING`. Dado que ela ajusta a duração para
  // 105 min na aprovação (acima de 90, passo de 15), então é aceito se não houver conflito.
  it('[CA-3.11] escolher o procedimento de 60 min preenche a duração e envia os dois', async () => {
    const updated = pendingDto({ status: 'CONFIRMED', allowedActions: [] });
    const { user, onDone, onOpenChange } = setup(() => json(200, updated));
    expect(duration()).toHaveValue(30);

    await openProcedures(user);
    await user.click(screen.getByRole('option', { name: /Canal/ }));
    expect(duration()).toHaveValue(60);
    await user.click(confirm());

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(updated), WAIT);
    expect(bodiesTo(fetchMock, 'POST', APPROVE)).toEqual([
      { serviceId: CANAL.id, durationMinutes: 60 },
    ]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('[CA-3.11] 105 min (acima de 90, passo de 15) é aceito; sem trocar o procedimento, não vai serviceId', async () => {
    const { user, onDone } = setup(
      confirmed,
      pendingDto({ serviceId: LIMPEZA.id, procedureName: LIMPEZA.name }),
    );
    expect(duration()).toHaveAttribute('step', '15');

    await setDuration(user, '105');
    await user.click(confirm());

    await waitFor(() => expect(onDone).toHaveBeenCalled(), WAIT);
    expect(bodiesTo(fetchMock, 'POST', APPROVE)).toEqual([{ durationMinutes: 105 }]);
  });

  it('[CA-3.11] a duração começa na atual do pedido', () => {
    setup(confirmed, pendingDto({ endAt: clinicLocalToIso('2026-11-09', '09:45') }));
    expect(duration()).toHaveValue(45);
  });

  it('[CA-3.11] pedido sem procedimento: "Sem procedimento" é opção', async () => {
    const { user } = setup(confirmed);
    await openProcedures(user);
    expect(screen.getByRole('option', { name: PENDING_TEXTS.noProcedure })).toBeInTheDocument();
  });

  it('[CA-3.11] pedido com procedimento: "Sem procedimento" não é opção (a API não remove)', async () => {
    const { user } = setup(
      confirmed,
      pendingDto({ serviceId: LIMPEZA.id, procedureName: LIMPEZA.name }),
    );
    await openProcedures(user);
    expect(screen.getByRole('option', { name: /Limpeza/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: PENDING_TEXTS.noProcedure })).toBeNull();
  });

  it('[CA-3.11] 409 APPOINTMENT_OVERLAP: o diálogo fica aberto e mostra o conflito', async () => {
    const { user, onDone, onOpenChange, onInvalidState } = setup(() =>
      apiError(409, 'APPOINTMENT_OVERLAP', {
        conflicts: [
          {
            id: 'c1',
            patientName: 'Bruno',
            startAt: clinicLocalToIso('2026-11-09', '09:30'),
            endAt: clinicLocalToIso('2026-11-09', '10:00'),
          },
        ],
      }),
    );

    await setDuration(user, '60');
    await user.click(confirm());

    expect(
      await screen.findByText('Conflita com Bruno, 09:30–10:00', undefined, WAIT),
    ).toBeInTheDocument();
    expect(dialog()).toHaveTextContent('Conflita com Bruno, 09:30–10:00');
    expect(onDone).not.toHaveBeenCalled();
    expect(onInvalidState).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('[CA-3.11] 422 PROCEDURE_INACTIVE: a mensagem fica no diálogo', async () => {
    const { user, onDone, onOpenChange } = setup(() => apiError(422, 'PROCEDURE_INACTIVE'));
    await user.click(confirm());
    expect(
      await screen.findByText(messageFor('PROCEDURE_INACTIVE'), undefined, WAIT),
    ).toBeInTheDocument();
    expect(dialog()).toHaveTextContent(messageFor('PROCEDURE_INACTIVE'));
    expect(onDone).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});

describe('[RN-26] aprovar depois do prazo', () => {
  it('[CA-3.11] 409 APPROVAL_EXPIRED: fecha e entrega a mensagem a quem hospeda', async () => {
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
    expect(bodiesTo(fetchMock, 'POST', APPROVE)).toHaveLength(1);
  });
});
