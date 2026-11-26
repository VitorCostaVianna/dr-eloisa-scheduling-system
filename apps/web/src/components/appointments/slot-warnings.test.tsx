import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { SlotWarnings, warningText } from './slot-warnings';

// Camada W. Textos pt-BR dos avisos de encaixe (Tarefa 10; contrato da tela no brief).
afterEach(cleanup);

const block = (reason: string | null) => ({
  kind: 'IN_BLOCK' as const,
  blockId: 'b1',
  reason,
  startAt: clinicLocalToIso('2026-11-09', '13:30'),
  endAt: clinicLocalToIso('2026-11-09', '15:00'),
});

describe('[RN-34] textos dos avisos de encaixe', () => {
  it('[W] fora do horário', () => {
    expect(warningText({ kind: 'OUTSIDE_WORKING_HOURS' })).toBe('Fora do horário de atendimento');
  });

  it('[W] feriado com o nome', () => {
    expect(warningText({ kind: 'HOLIDAY', holidayName: 'Consciência Negra' })).toBe(
      'Dia de feriado: Consciência Negra',
    );
  });

  it('[W] bloqueio com motivo, horários no fuso da clínica', () => {
    expect(warningText(block('Curso'))).toBe('Dentro do bloqueio das 13:30 às 15:00 — Curso');
  });

  it('[W] bloqueio sem motivo', () => {
    expect(warningText(block(null))).toBe('Dentro do bloqueio das 13:30 às 15:00');
  });

  it('[W] lista vazia não renderiza nada; com avisos, um item por aviso com data-kind', () => {
    const { container } = render(<SlotWarnings warnings={[]} />);
    expect(container).toBeEmptyDOMElement();
    cleanup();
    render(<SlotWarnings warnings={[{ kind: 'OUTSIDE_WORKING_HOURS' }, block('Curso')]} />);
    const items = screen.getByRole('list', { name: 'Avisos do horário' }).querySelectorAll('li');
    expect([...items].map((li) => [li.dataset.kind, li.textContent])).toEqual([
      ['OUTSIDE_WORKING_HOURS', 'Fora do horário de atendimento'],
      ['IN_BLOCK', 'Dentro do bloqueio das 13:30 às 15:00 — Curso'],
    ]);
  });
});
