import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CalendarAppointmentDto, CalendarResponse } from '@sistema-agendamento/shared-types';
import { addDays, clinicLocalToIso, formatClinicDate } from '@/lib/clinic-time';
import { AppointmentDialogProvider } from '@/components/appointments/appointment-dialog';
import { WeekView } from './week-view';

// Camada W. Task 13b: a WeekView usa os limites da semana em linhas, rótulos de hora, posição
// dos blocos e clique na grade. Semana de segunda 09/11/2026.
//
// Contratos assumidos (os da WeekView atual): um rótulo "HH:00" por hora da grade, no início da
// hora (sem rótulo para o fim); linhas via `grid-template-rows: repeat(<slots>, …)`; bloco
// posicionado por `grid-row: "<topSlot+1> / span <n>"`.
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const MONDAY = '2026-11-09';
const at = (offset: number, hhmm: string) => clinicLocalToIso(addDays(MONDAY, offset), hhmm);
const dates = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(MONDAY, i));

const fetchMock = vi.fn();
beforeEach(() => {
  // Só a data é falsa: os timers seguem reais para o findByRole.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(clinicLocalToIso(MONDAY, '00:00')));
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (_url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(init.body as string) : {};
    return new Response(
      JSON.stringify({ startAt: body.startAt, endAt: body.startAt, warnings: [], conflicts: [], patient: null }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function appt(id: string, contactName: string, startAt: string, endAt: string): CalendarAppointmentDto {
  return {
    id,
    startAt,
    endAt,
    status: 'CONFIRMED',
    contactName,
    procedureName: null,
    onHoliday: false,
    outsideWorkingHours: true,
  };
}

function calendar(appointments: CalendarAppointmentDto[]): CalendarResponse {
  return {
    timeZone: 'America/Sao_Paulo',
    days: dates.map((date, i) => ({ date, dayOfWeek: (i + 1) % 7, workingHours: [], holiday: null })),
    blocks: [],
    appointments,
  };
}

const stretched = () =>
  calendar([
    appt('cedo', 'Ana Cedo', at(0, '06:30'), at(0, '07:00')),
    appt('tarde', 'Bia Tarde', at(1, '19:00'), at(1, '19:45')),
  ]);

/** Rótulos de hora da régua: "HH:00" fora de qualquer item das colunas. */
function rulerLabels(): HTMLElement[] {
  return screen
    .getAllByText(/^\d{2}:00$/)
    .filter((el) => !el.closest('[role="listitem"]'));
}

const hourTexts = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `${String(from + i).padStart(2, '0')}:00`);

const column = (date: string) => screen.getByRole('list', { name: formatClinicDate(date) });

/** Número de linhas de 15 min declarado em `grid-template-rows: repeat(n, …)`. */
function rowCount(el: HTMLElement): number {
  const match = /repeat\(\s*(\d+)\s*,/.exec(el.style.gridTemplateRows);
  expect(match, `grid-template-rows: "${el.style.gridTemplateRows}"`).not.toBeNull();
  return Number(match![1]);
}

function expectGridRows(slots: number) {
  for (const date of dates) expect(rowCount(column(date)), `linhas de ${date}`).toBe(slots);
  const ruler = rulerLabels()[0].parentElement as HTMLElement;
  expect(rowCount(ruler), 'linhas da régua').toBe(slots);
}

const blockRow = (id: string) =>
  (document.querySelector(`[data-appointment-id="${id}"]`) as HTMLElement | null)?.style.gridRow;

function renderWithDialog(cal: CalendarResponse) {
  return render(
    <AppointmentDialogProvider procedures={[]}>
      <WeekView calendar={cal} weekStart={MONDAY} />
    </AppointmentDialogProvider>,
  );
}

/** Clica `offset` px abaixo do topo do slot picker de `date`, com a coluna a 1 px por minuto. */
function clickAt(date: string, heightPx: number, offset: number) {
  const picker = document.querySelector(`[data-slot-picker="${date}"]`) as HTMLElement;
  expect(picker, `slot picker de ${date}`).not.toBeNull();
  picker.getBoundingClientRect = () =>
    ({ top: 100, y: 100, left: 0, x: 0, width: 120, height: heightPx, right: 120, bottom: 100 + heightPx, toJSON: () => ({}) }) as DOMRect;
  fireEvent.click(picker, { clientY: 100 + offset, clientX: 60 });
}

// CA-2.23: Dado uma semana sem agendamento fora de 07:00–19:00, então a grade semanal vai das
// 07:00 às 19:00. Dado nela um encaixe (RN-34) 06:30–07:00 ou 19:00–19:45, então a grade
// daquela semana estica, em horas cheias, até conter o agendamento inteiro (06:00 e 20:00,
// nos exemplos) e ele aparece na posição do seu horário.
describe('[RN-34] grade semanal da WeekView', () => {
  it('[CA-2.23] sem agendamento fora de 07:00–19:00: rótulos 07:00 a 18:00 e 48 linhas', () => {
    render(
      <WeekView calendar={calendar([appt('a', 'Ana', at(0, '10:00'), at(0, '10:30'))])} weekStart={MONDAY} />,
    );
    expect(rulerLabels().map((el) => el.textContent)).toEqual(hourTexts(7, 19));
    expectGridRows(48);
    expect(blockRow('a')).toBe('13 / span 2');
  });

  it('[CA-2.23] encaixe 06:30–07:00: a grade começa às 06:00 e o bloco fica em 06:30', () => {
    render(
      <WeekView calendar={calendar([appt('cedo', 'Ana Cedo', at(0, '06:30'), at(0, '07:00'))])} weekStart={MONDAY} />,
    );
    expect(rulerLabels().map((el) => el.textContent)).toEqual(hourTexts(6, 19));
    expectGridRows(52);
    expect(column(MONDAY).textContent).toContain('Ana Cedo');
    expect(blockRow('cedo')).toBe('3 / span 2');
  });

  it('[CA-2.23] encaixe 19:00–19:45: a grade vai até 20:00 e o bloco fica em 19:00', () => {
    render(
      <WeekView calendar={calendar([appt('tarde', 'Bia Tarde', at(1, '19:00'), at(1, '19:45'))])} weekStart={MONDAY} />,
    );
    expect(rulerLabels().map((el) => el.textContent)).toEqual(hourTexts(7, 20));
    expectGridRows(52);
    expect(column(addDays(MONDAY, 1)).textContent).toContain('Bia Tarde');
    expect(blockRow('tarde')).toBe('49 / span 3');
  });

  it('[CA-2.23] os dois encaixes: 06:00–20:00 em todas as colunas, rótulos e blocos alinhados', () => {
    render(<WeekView calendar={stretched()} weekStart={MONDAY} />);
    const labels = rulerLabels();
    expect(labels.map((el) => el.textContent)).toEqual(hourTexts(6, 20));
    expect(labels.map((el) => el.style.gridRow)).toEqual(
      Array.from({ length: 14 }, (_, i) => `${i * 4 + 1} / span 4`),
    );
    expectGridRows(56);
    expect(blockRow('cedo')).toBe('3 / span 2');
    expect(blockRow('tarde')).toBe('53 / span 3');
  });

  it('[CA-2.23] o slot picker de cada coluna usa os limites esticados', () => {
    renderWithDialog(stretched());
    const pickers = Array.from(document.querySelectorAll('[data-slot-picker]'));
    expect(
      pickers.map((p) => [p.getAttribute('data-first-minute'), p.getAttribute('data-last-minute')]),
    ).toEqual(dates.map(() => ['360', '1200']));
  });

  it.each([
    [30, '06:30'],
    [240, '10:00'],
    [839, '19:45'],
  ])('[CA-2.23] grade 06:00–20:00: clique a %i px (1 px/min) abre a marcação às %s', async (offset, time) => {
    // Dado a grade esticada, com 840 px de altura
    renderWithDialog(stretched());
    // Quando clica na quinta
    clickAt('2026-11-12', 840, offset);
    // Então o diálogo abre com a data e a hora do clique
    await screen.findByRole('dialog', { name: 'Novo agendamento' });
    expect(screen.getByLabelText('Data')).toHaveValue('2026-11-12');
    expect(screen.getByLabelText('Hora')).toHaveValue(time);
  });
});
