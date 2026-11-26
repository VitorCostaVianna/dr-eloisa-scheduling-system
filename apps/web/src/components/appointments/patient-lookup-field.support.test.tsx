import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { PatientSummaryDto } from '@sistema-agendamento/shared-types';
import { PatientLookupField } from './patient-lookup-field';

// Camada W. Apoio do implementador (rodada 1, I-1 e menor 2): resposta de busca de um telefone
// que já mudou não pode ser aplicada.
const fetchMock = vi.fn();
const MARIA: PatientSummaryDto = {
  id: 'p1',
  name: 'Maria Souza',
  phone: '+5531999990001',
  email: 'maria@example.com',
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function Harness({ onFound }: { onFound: (p: PatientSummaryDto) => void }) {
  const [phone, setPhone] = useState('');
  return <PatientLookupField value={phone} onChange={setPhone} onPatientFound={onFound} />;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-30] busca de paciente pelo telefone (apoio)', () => {
  it('[W] busca em voo é descartada se o telefone muda antes da resposta', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    fetchMock.mockImplementation(async () => {
      await gate;
      return json({ patient: MARIA });
    });
    const onFound = vi.fn();
    render(<Harness onFound={onFound} />);
    const input = screen.getByLabelText('Telefone');

    fireEvent.change(input, { target: { value: '31999990001' } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: '31999990010' } });
    await act(async () => {
      release();
      await gate;
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onFound).not.toHaveBeenCalled();
    expect(screen.queryByText(/Paciente já cadastrado/)).not.toBeInTheDocument();
  });

  it('[W] mudar o telefone depois de achar limpa "Paciente já cadastrado"', async () => {
    fetchMock.mockImplementation(async () => json({ patient: MARIA }));
    render(<Harness onFound={vi.fn()} />);
    const input = screen.getByLabelText('Telefone');
    fireEvent.change(input, { target: { value: '31999990001' } });
    fireEvent.blur(input);
    expect(await screen.findByText('Paciente já cadastrado: Maria Souza')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '3199999001' } });

    expect(screen.queryByText(/Paciente já cadastrado/)).not.toBeInTheDocument();
  });
});
