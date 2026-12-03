import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type {
  CalendarAppointmentDto,
  CalendarResponse,
} from '@sistema-agendamento/shared-types';
import { addDays, clinicLocalToIso, formatClinicDate } from '@/lib/clinic-time';
import { WeekView } from './week-view';

// Camada W. Tarefa 9 da fatia 2. Semana de segunda 16/11/2026 a domingo 22/11/2026 (a mesma
// do e2e). Instantes sempre por clinicLocalToIso: 10:00 em Brasília é 13:00Z, então um bloco
// que mostrasse 13:00 estaria no fuso errado.
// Sem relógio falso de propósito: a WeekView não lê "agora" (nem Date.now nem todayInClinic);
// tudo o que ela mostra vem do `calendar` e do `weekStart` fixos abaixo. Se ela passar a ler o
// relógio (ex.: destaque de "hoje"), este teste precisa fixá-lo.
//
// Contratos assumidos (ver relatório da Tarefa 9):
// - cada agendamento é um elemento com `data-status="<STATUS>"` (já existe desde a fatia 1);
// - o PENDING tem o rótulo textual visível "Pendente" (não só cor/borda e não só `sr-only`);
// - o horário aparece como "HH:mm–HH:mm" (travessão –, U+2013) no fuso da clínica;
// - procedimento nulo aparece como "Sem procedimento".
const MONDAY = '2026-11-16';
const at = (dayOffset: number, hhmm: string) =>
  clinicLocalToIso(addDays(MONDAY, dayOffset), hhmm);

afterEach(cleanup);

function calendarWith(appointments: CalendarAppointmentDto[]): CalendarResponse {
  return {
    timeZone: 'America/Sao_Paulo',
    days: [0, 1, 2, 3, 4, 5, 6].map((i) => ({
      date: addDays(MONDAY, i),
      dayOfWeek: (i + 1) % 7,
      workingHours: [],
      holiday: null,
    })),
    blocks: [],
    appointments,
  };
}

const confirmed: CalendarAppointmentDto = {
  id: 'a-confirmed',
  startAt: at(0, '10:00'),
  endAt: at(0, '10:30'),
  status: 'CONFIRMED',
  contactName: 'Maria',
  procedureName: 'Limpeza',
  onHoliday: false,
  outsideWorkingHours: false,
};

const pending: CalendarAppointmentDto = {
  id: 'a-pending',
  startAt: at(1, '09:00'),
  endAt: at(1, '09:30'),
  status: 'PENDING',
  contactName: 'João',
  procedureName: null,
  onHoliday: false,
  outsideWorkingHours: false,
};

/** O bloco do agendamento (`data-status`) dentro da coluna do dia. */
function blockOf(date: string, contactName: string): HTMLElement {
  const column = screen.getByRole('list', { name: formatClinicDate(date) });
  const blocks = Array.from(
    column.querySelectorAll<HTMLElement>('[data-status]'),
  ).filter((el) => el.textContent?.includes(contactName));
  expect(blocks, `blocos de "${contactName}" em ${date}`).toHaveLength(1);
  return blocks[0];
}

/** Texto escondido só para leitor de tela não conta como "visual". */
function isScreenReaderOnly(el: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.classList.contains('sr-only')) return true;
  }
  return false;
}

describe('[RN-13] [RN-30] visão semanal', () => {
  // CA-2.15: Dado a visão semanal, então ela mostra os agendamentos com nome, horário,
  // procedimento e status (pendente visualmente distinto), bloqueios, feriados,
  // desbloqueios e as faixas de atendimento, tudo no fuso da clínica.
  it('[CA-2.15] PENDING ao lado de CONFIRMED: rótulo visível "Pendente" e data-status/classe distintos', () => {
    // Dado um CONFIRMED seg 16/11 10:00 e um PENDING ter 17/11 09:00
    render(
      <WeekView calendar={calendarWith([confirmed, pending])} weekStart={MONDAY} />,
    );

    // Então
    const pendingBlock = blockOf('2026-11-17', 'João');
    const confirmedBlock = blockOf('2026-11-16', 'Maria');
    expect(pendingBlock.getAttribute('data-status')).toBe('PENDING');
    expect(confirmedBlock.getAttribute('data-status')).toBe('CONFIRMED');
    expect(pendingBlock.className).not.toBe(confirmedBlock.className);

    // Rótulo textual "Pendente", visível (não só sr-only), só no PENDING
    const labels = within(pendingBlock).queryAllByText('Pendente', { exact: true });
    expect(labels, 'rótulo "Pendente" no bloco PENDING').toHaveLength(1);
    expect(
      isScreenReaderOnly(labels[0]),
      'o rótulo "Pendente" não pode ser só sr-only',
    ).toBe(false);
    expect(
      within(confirmedBlock).queryAllByText('Pendente', { exact: true }),
    ).toHaveLength(0);
  });

  it('[CA-2.15] cada bloco mostra nome, "HH:mm–HH:mm" no fuso da clínica e procedimento ("Sem procedimento" quando nulo)', () => {
    // Dado os mesmos dois agendamentos (o PENDING sem procedimento)
    render(
      <WeekView calendar={calendarWith([confirmed, pending])} weekStart={MONDAY} />,
    );

    // Então o CONFIRMED: Maria, 10:00–10:30 (não 13:00Z), Limpeza
    const confirmedBlock = blockOf('2026-11-16', 'Maria');
    expect(within(confirmedBlock).getByText('Maria')).toBeTruthy();
    expect(confirmedBlock.textContent).toMatch(/10:00\s?–\s?10:30/);
    expect(confirmedBlock.textContent).not.toMatch(/13:00/);
    expect(within(confirmedBlock).getByText('Limpeza')).toBeTruthy();
    expect(confirmedBlock.textContent).not.toContain('Sem procedimento');

    // E o PENDING: João, 09:00–09:30 (não 12:00Z), "Sem procedimento"
    const pendingBlock = blockOf('2026-11-17', 'João');
    expect(within(pendingBlock).getByText('João')).toBeTruthy();
    expect(pendingBlock.textContent).toMatch(/09:00\s?–\s?09:30/);
    expect(pendingBlock.textContent).not.toMatch(/12:00/);
    expect(
      within(pendingBlock).getByText('Sem procedimento', { exact: true }),
    ).toBeTruthy();
  });
});
