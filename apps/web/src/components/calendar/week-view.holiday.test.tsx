import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { CalendarResponse } from '@sistema-agendamento/shared-types';
import { addDays, clinicLocalToIso, formatClinicDate } from '@/lib/clinic-time';
import { WeekView } from './week-view';

// Camada W. Task 13b. Semana de segunda 16/11/2026; sexta 20/11 = Consciência Negra. A API
// continua mandando as faixas no feriado: quem esconde é a WeekView. Sem relógio falso: a
// WeekView não lê "agora".
const MONDAY = '2026-11-16';
const FRIDAY = '2026-11-20';
const at = (offset: number, hhmm: string) => clinicLocalToIso(addDays(MONDAY, offset), hhmm);

afterEach(cleanup);

function calendar(overridden: boolean): CalendarResponse {
  return {
    timeZone: 'America/Sao_Paulo',
    days: [0, 1, 2, 3, 4, 5, 6].map((i) => ({
      date: addDays(MONDAY, i),
      dayOfWeek: (i + 1) % 7,
      workingHours:
        i === 0 || i === 4
          ? [
              { startAt: at(i, '08:00'), endAt: at(i, '10:30') },
              { startAt: at(i, '13:30'), endAt: at(i, '17:00') },
            ]
          : [],
      holiday: i === 4 ? { name: 'Consciência Negra', overridden } : null,
    })),
    blocks: [
      { id: 'b1', startAt: at(4, '14:00'), endAt: at(4, '15:00'), reason: 'Plantão', createdAt: at(0, '00:00') },
    ],
    appointments: [
      {
        id: 'a1',
        startAt: at(4, '09:00'),
        endAt: at(4, '09:30'),
        status: 'CONFIRMED',
        contactName: 'Maria Feriado',
        procedureName: null,
        onHoliday: !overridden,
        outsideWorkingHours: false,
      },
    ],
  };
}

const column = (date: string) => screen.getByRole('list', { name: formatClinicDate(date) });
const bandRows = (date: string) =>
  Array.from(column(date).querySelectorAll<HTMLElement>('[data-kind="working-hours"]')).map(
    (el) => el.style.gridRow,
  );

// 08:00–10:30 e 13:30–17:00 na grade que começa às 07:00.
const BANDS = ['5 / span 10', '27 / span 14'];

// CA-2.24: Dado um feriado fechado, então o dia não mostra as faixas de atendimento. Dado que
// ela desbloqueia o feriado (RN-46), então as faixas aparecem.
describe('[RN-46] faixas de atendimento no feriado', () => {
  it('[CA-2.24] feriado fechado: a sexta não mostra faixas; os outros dias mostram', () => {
    render(<WeekView calendar={calendar(false)} weekStart={MONDAY} />);
    expect(bandRows(FRIDAY)).toEqual([]);
    expect(bandRows(MONDAY)).toEqual(BANDS);
  });

  it('[CA-2.24] feriado fechado: agendamento e bloqueio do dia continuam na coluna', () => {
    render(<WeekView calendar={calendar(false)} weekStart={MONDAY} />);
    expect(bandRows(FRIDAY)).toEqual([]);
    expect(column(FRIDAY).textContent).toContain('Maria Feriado');
    expect(column(FRIDAY).textContent).toContain('Bloqueado: Plantão');
  });

  it('[CA-2.24] desbloqueado o feriado, as faixas aparecem', () => {
    // Dado o feriado fechado
    const { rerender } = render(<WeekView calendar={calendar(false)} weekStart={MONDAY} />);
    expect(bandRows(FRIDAY)).toEqual([]);
    // Quando ela desbloqueia
    rerender(<WeekView calendar={calendar(true)} weekStart={MONDAY} />);
    // Então
    expect(bandRows(FRIDAY)).toEqual(BANDS);
    expect(bandRows(MONDAY)).toEqual(BANDS);
  });
});
