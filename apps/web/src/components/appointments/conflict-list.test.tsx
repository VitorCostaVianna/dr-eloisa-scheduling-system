import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ConflictDto } from '@sistema-agendamento/shared-types';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { ConflictList, conflictText } from './conflict-list';

// Camada W. Texto do conflito (RN-33: horário e nome, painel autenticado).
afterEach(cleanup);

const ana: ConflictDto = {
  id: 'a1',
  startAt: clinicLocalToIso('2026-11-09', '09:00'),
  endAt: clinicLocalToIso('2026-11-09', '10:00'),
  patientName: 'Ana',
  status: 'CONFIRMED',
};

describe('[RN-33] texto do conflito', () => {
  it('[W] "Conflita com Ana, 09:00–10:00" (fuso da clínica, travessão U+2013)', () => {
    expect(conflictText(ana)).toBe('Conflita com Ana, 09:00–10:00');
  });

  it('[W] lista com um item por conflito, com data-conflict-id', () => {
    render(<ConflictList conflicts={[ana]} />);
    const item = screen.getByRole('list', { name: 'Conflitos' }).querySelector('li');
    expect(item?.dataset.conflictId).toBe('a1');
    expect(item).toHaveTextContent('Conflita com Ana, 09:00–10:00');
  });
});
