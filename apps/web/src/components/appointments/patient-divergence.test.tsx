import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AppointmentDto } from '@sistema-agendamento/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiError,
  bodiesTo,
  json,
  pendingDto,
  routeFetch,
  WAIT,
  type Handler,
} from '@/components/pending/pending-test-support';
import { PENDING_LABELS, PENDING_TEXTS } from '@/components/pending/pending-texts';
import { messageFor } from '@/lib/api-errors';
import { PatientDivergence } from './patient-divergence';

// Camada W. Tarefa 9 da fatia 3: divergência de cadastro (RN-15).
vi.setConfig({ testTimeout: 15_000 });

const fetchMock = vi.fn();
const PATCH_PATH = '/patients/p1';
const record = { id: 'p1', name: 'Maria Silva', phone: '+5511988887777', email: 'a@x.com' };

function diverging(differs = { name: true, email: true }): AppointmentDto {
  return pendingDto({
    contactName: differs.name ? 'Mari' : 'Maria Silva',
    contactEmail: differs.email ? 'b@y.com' : 'a@x.com',
    patient: record,
    patientDiffers: differs,
  });
}

function setup(dto: AppointmentDto, patch: Handler) {
  routeFetch(fetchMock, { [`PATCH ${PATCH_PATH}`]: patch });
  const onUpdated = vi.fn();
  const view = render(<PatientDivergence appointment={dto} onUpdated={onUpdated} />);
  return { ...view, onUpdated, user: userEvent.setup({ delay: null }) };
}

const update = () => screen.getByRole('button', { name: PENDING_LABELS.updatePatient });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-15] atualizar o cadastro a partir do pedido', () => {
  // CA-3.7: Dado um telefone que já é paciente "Maria Silva" com e-mail `a@x.com`, quando
  // alguém pede com esse telefone, nome "Mari" e e-mail `b@y.com`, então o `Patient` continua
  // "Maria Silva"/`a@x.com`, o agendamento guarda "Mari"/`b@y.com`, e o painel mostra o aviso
  // de divergência com opção de atualizar o cadastro.
  it.each([
    ['nome e e-mail', { name: true, email: true }, { name: 'Mari', email: 'b@y.com' }],
    ['só o nome', { name: true, email: false }, { name: 'Mari' }],
    ['só o e-mail', { name: false, email: true }, { email: 'b@y.com' }],
  ])('[CA-3.7] %s: mostra o cadastro e envia só o que difere', async (_what, differs, body) => {
    const patient = { ...record, ...body };
    const { user, onUpdated, container } = setup(diverging(differs), () => json(200, patient));
    expect(container).toHaveTextContent(PENDING_TEXTS.patientRecord('Maria Silva', 'a@x.com'));
    // Nada muda sem a dentista decidir.
    expect(fetchMock).not.toHaveBeenCalled();

    await user.click(update());

    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(patient), WAIT);
    expect(bodiesTo(fetchMock, 'PATCH', PATCH_PATH)).toEqual([body]);
  });

  it('[CA-3.7] sem divergência: não mostra nada', () => {
    const { container } = setup(diverging({ name: false, email: false }), () => json(200, record));
    expect(container).toBeEmptyDOMElement();
  });

  it('[CA-3.7] erro da API: mostra a mensagem e não avisa atualização', async () => {
    const { user, onUpdated } = setup(diverging(), () => apiError(400, 'VALIDATION_FAILED'));
    await user.click(update());
    expect(
      await screen.findByText(messageFor('VALIDATION_FAILED'), undefined, WAIT),
    ).toBeInTheDocument();
    expect(onUpdated).not.toHaveBeenCalled();
  });
});
