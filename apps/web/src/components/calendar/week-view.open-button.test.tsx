import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { CalendarAppointmentDto, CalendarResponse } from '@sistema-agendamento/shared-types';
import { addDays, clinicLocalToIso } from '@/lib/clinic-time';
import { AppointmentDialogProvider } from '@/components/appointments/appointment-dialog';
import { WeekView } from './week-view';

// Camada W. Teste do testador (Tarefa 11, achado I1 da revisão): o botão transparente que cobre
// o bloco é o que recebe o hover e o foco, então ele precisa identificar o agendamento. Sem
// relógio falso de propósito: a WeekView não lê "agora"; tudo vem do `calendar` e do `weekStart`.
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const MONDAY = '2026-11-16';
const at = (hhmm: string) => clinicLocalToIso(MONDAY, hhmm);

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

afterEach(cleanup);

describe('[RN-45] botão de abrir identifica o agendamento na visão semanal', () => {
  // Achado I1 (sem CA): dois agendamentos no mesmo horário, fora do horário de atendimento
  // (selo da RN-45), com nomes diferentes. Cada botão de abrir tem nome acessível próprio, com
  // horário, paciente e procedimento, e o `title` traz o nome completo que o bloco trunca.
  it('dois agendamentos às 07:00–07:30: botões com nomes acessíveis distintos e title com o nome completo', () => {
    // Dado
    const first: CalendarAppointmentDto = {
      id: 'a-first',
      startAt: at('07:00'),
      endAt: at('07:30'),
      status: 'CONFIRMED',
      contactName: 'Maria Aparecida dos Santos Ferreira',
      procedureName: 'Limpeza',
      onHoliday: false,
      outsideWorkingHours: true,
    };
    const second: CalendarAppointmentDto = {
      ...first,
      id: 'a-second',
      status: 'PENDING',
      contactName: 'Joana Beatriz Cavalcanti',
      procedureName: 'Clareamento',
    };

    // Quando
    render(
      <AppointmentDialogProvider procedures={[]}>
        <WeekView calendar={calendarWith([first, second])} weekStart={MONDAY} />
      </AppointmentDialogProvider>,
    );

    // Então
    const buttons = screen.getAllByRole('button', { name: /^Abrir agendamento/ });
    expect(buttons).toHaveLength(2);
    const names = buttons.map((b) => b.getAttribute('aria-label') ?? '');
    expect(new Set(names).size).toBe(2);

    for (const dto of [first, second]) {
      const button = buttons.find((b) => b.closest(`[data-appointment-id="${dto.id}"]`) !== null);
      expect(button, `botão de ${dto.contactName}`).toBeDefined();
      const name = button!.getAttribute('aria-label') ?? '';
      expect(name).toContain('07:00–07:30');
      expect(name).toContain(dto.contactName);
      expect(name).toContain(dto.procedureName!);
      const title = button!.getAttribute('title') ?? '';
      expect(title).toContain(dto.contactName);
      expect(title).toContain('07:00–07:30');
      expect(title).toContain(dto.procedureName!);
    }
  });
});
