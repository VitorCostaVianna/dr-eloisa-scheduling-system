import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { CalendarAppointmentDto, CalendarResponse } from '@sistema-agendamento/shared-types';
import { addDays, clinicLocalToIso } from '@/lib/clinic-time';
import { AppointmentDialogProvider } from '@/components/appointments/appointment-dialog';
import { WeekView } from './week-view';

// Camada W. Apoio do implementador (Tarefa 11, revisão I1): o botão que cobre o bloco carrega
// horário, nome e procedimento no nome acessível e no `title` (o hover mostra o nome completo,
// que o bloco trunca; dois encaixes no mesmo horário ficam distinguíveis).
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const MONDAY = '2026-11-09';
const at = (hhmm: string) => clinicLocalToIso(MONDAY, hhmm);

function appointment(over: Partial<CalendarAppointmentDto>): CalendarAppointmentDto {
  return {
    id: 'a1',
    startAt: at('09:00'),
    endAt: at('09:30'),
    status: 'CONFIRMED',
    contactName: 'Maria Aparecida dos Santos Ferreira',
    procedureName: 'Limpeza',
    onHoliday: false,
    outsideWorkingHours: false,
    ...over,
  };
}

function calendar(appointments: CalendarAppointmentDto[]): CalendarResponse {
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

afterEach(cleanup);

describe('[RN-45] bloco clicável identifica o agendamento (apoio)', () => {
  it('[W] aria-label e title com horário, nome completo e procedimento', () => {
    render(
      <AppointmentDialogProvider procedures={[]}>
        <WeekView calendar={calendar([appointment({})])} weekStart={MONDAY} />
      </AppointmentDialogProvider>,
    );
    const button = screen.getByRole('button', {
      name: 'Abrir agendamento 09:00–09:30, Maria Aparecida dos Santos Ferreira, Limpeza',
    });
    expect(button).toHaveAttribute('title', '09:00–09:30, Maria Aparecida dos Santos Ferreira, Limpeza');
  });

  it('[W] sem procedimento: "Sem procedimento"; dois encaixes no mesmo horário têm nomes distintos', () => {
    render(
      <AppointmentDialogProvider procedures={[]}>
        <WeekView
          calendar={calendar([
            appointment({ id: 'a1', contactName: 'Ana', procedureName: null }),
            appointment({ id: 'a2', contactName: 'Bia' }),
          ])}
          weekStart={MONDAY}
        />
      </AppointmentDialogProvider>,
    );
    expect(
      screen.getByRole('button', { name: 'Abrir agendamento 09:00–09:30, Ana, Sem procedimento' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Abrir agendamento 09:00–09:30, Bia, Limpeza' }),
    ).toBeInTheDocument();
  });
});
