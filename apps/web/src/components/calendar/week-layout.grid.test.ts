import { describe, expect, it } from 'vitest';
import type { CalendarAppointmentDto, CalendarResponse } from '@sistema-agendamento/shared-types';
import { addDays, clinicLocalToIso } from '@/lib/clinic-time';
import { gridBounds, layoutWeek } from './week-layout';

// Camada W (função pura). Task 13b: limites da grade semanal. Semana de segunda 09/11/2026 a
// domingo 15/11/2026; instantes sempre pela clinic-time. Dia de deslocamento -1 = domingo
// anterior; 7 = segunda seguinte.
const MONDAY = '2026-11-09';
const at = (offset: number, hhmm: string) => clinicLocalToIso(addDays(MONDAY, offset), hhmm);

function appt(id: string, startAt: string, endAt: string): CalendarAppointmentDto {
  return {
    id,
    startAt,
    endAt,
    status: 'CONFIRMED',
    contactName: 'Maria',
    procedureName: null,
    onHoliday: false,
    outsideWorkingHours: true,
  };
}

function calendar(over: Partial<CalendarResponse> = {}): CalendarResponse {
  return {
    timeZone: 'America/Sao_Paulo',
    days: [0, 1, 2, 3, 4, 5, 6].map((i) => ({
      date: addDays(MONDAY, i),
      dayOfWeek: (i + 1) % 7,
      workingHours: [],
      holiday: null,
    })),
    blocks: [],
    appointments: [],
    ...over,
  };
}

const withAppointments = (...appointments: CalendarAppointmentDto[]) => calendar({ appointments });

// CA-2.23: Dado uma semana sem agendamento fora de 07:00–19:00, então a grade semanal vai das
// 07:00 às 19:00. Dado nela um encaixe (RN-34) 06:30–07:00 ou 19:00–19:45, então a grade
// daquela semana estica, em horas cheias, até conter o agendamento inteiro (06:00 e 20:00,
// nos exemplos) e ele aparece na posição do seu horário.
describe('[RN-34] limites da grade semanal (gridBounds)', () => {
  it('[CA-2.23] semana sem nenhum agendamento: 07:00–19:00', () => {
    expect(gridBounds(calendar())).toEqual({ firstMinute: 420, lastMinute: 1140 });
  });

  it('[CA-2.23] agendamentos encostados nas bordas (07:00–07:30 e 18:30–19:00) não esticam', () => {
    const cal = withAppointments(
      appt('a', at(0, '07:00'), at(0, '07:30')),
      appt('b', at(4, '18:30'), at(4, '19:00')),
    );
    expect(gridBounds(cal)).toEqual({ firstMinute: 420, lastMinute: 1140 });
  });

  it('[CA-2.23] encaixe 06:30–07:00 estica o início para 06:00', () => {
    const cal = withAppointments(appt('a', at(1, '06:30'), at(1, '07:00')));
    expect(gridBounds(cal)).toEqual({ firstMinute: 360, lastMinute: 1140 });
  });

  it('[CA-2.23] encaixe 19:00–19:45 estica o fim para 20:00', () => {
    const cal = withAppointments(appt('a', at(2, '19:00'), at(2, '19:45')));
    expect(gridBounds(cal)).toEqual({ firstMinute: 420, lastMinute: 1200 });
  });

  it('[CA-2.23] os dois encaixes em dias diferentes: 06:00–20:00', () => {
    const cal = withAppointments(
      appt('b', at(5, '19:00'), at(5, '19:45')),
      appt('a', at(0, '06:30'), at(0, '07:00')),
    );
    expect(gridBounds(cal)).toEqual({ firstMinute: 360, lastMinute: 1200 });
  });

  it('[CA-2.23] início e fim já em hora cheia (06:00–06:30, 19:30–20:00) não sobram uma hora', () => {
    const cal = withAppointments(
      appt('a', at(0, '06:00'), at(0, '06:30')),
      appt('b', at(0, '19:30'), at(0, '20:00')),
    );
    expect(gridBounds(cal)).toEqual({ firstMinute: 360, lastMinute: 1200 });
  });

  it('[CA-2.23] o dia local vem do fuso da clínica: 22:00–22:15 estica o fim para 23:00', () => {
    // 22:00 em Brasília já é o dia seguinte em UTC.
    const cal = withAppointments(appt('a', at(0, '22:00'), at(0, '22:15')));
    expect(gridBounds(cal)).toEqual({ firstMinute: 420, lastMinute: 1380 });
  });

  it('[CA-2.23] fim exatamente na meia-noite vale 1440', () => {
    const cal = withAppointments(appt('a', at(0, '23:00'), at(1, '00:00')));
    expect(gridBounds(cal)).toEqual({ firstMinute: 420, lastMinute: 1440 });
  });

  it('[CA-2.23] agendamento que cruza a meia-noite dentro da semana (seg 23:30 a ter 00:30): 00:00–24:00', () => {
    const cal = withAppointments(appt('a', at(0, '23:30'), at(1, '00:30')));
    expect(gridBounds(cal)).toEqual({ firstMinute: 0, lastMinute: 1440 });
  });

  it('[CA-2.23] vindo do domingo anterior (23:30 a seg 00:30): só o trecho de segunda conta (início 00:00)', () => {
    const cal = withAppointments(appt('a', at(-1, '23:30'), at(0, '00:30')));
    expect(gridBounds(cal)).toEqual({ firstMinute: 0, lastMinute: 1140 });
  });

  it('[CA-2.23] saindo da semana (dom 23:30 a seg seguinte 00:30): só o trecho de domingo conta (fim 24:00)', () => {
    const cal = withAppointments(appt('a', at(6, '23:30'), at(7, '00:30')));
    expect(gridBounds(cal)).toEqual({ firstMinute: 420, lastMinute: 1440 });
  });

  it('[CA-2.23] agendamento inteiramente fora da semana exibida não estica', () => {
    const cal = withAppointments(
      appt('antes', at(-1, '05:00'), at(-1, '05:30')),
      appt('depois', at(7, '21:00'), at(7, '21:30')),
    );
    expect(gridBounds(cal)).toEqual({ firstMinute: 420, lastMinute: 1140 });
  });

  it('[CA-2.23] bloqueios e faixas de atendimento fora de 07:00–19:00 não esticam', () => {
    const base = calendar();
    const cal = calendar({
      days: base.days.map((d, i) => ({
        ...d,
        workingHours: i === 0 ? [{ startAt: at(0, '05:00'), endAt: at(0, '22:00') }] : [],
      })),
      blocks: [
        { id: 'b1', startAt: at(1, '00:00'), endAt: at(3, '00:00'), reason: null, createdAt: at(0, '00:00') },
      ],
    });
    expect(gridBounds(cal)).toEqual({ firstMinute: 420, lastMinute: 1140 });
  });

  it('[CA-2.23] com os limites da semana, os encaixes ficam inteiros na posição do horário', () => {
    // Dado
    const cal = withAppointments(
      appt('cedo', at(0, '06:30'), at(0, '07:00')),
      appt('tarde', at(0, '19:00'), at(0, '19:45')),
    );
    // Quando
    const { appointments } = layoutWeek(cal, gridBounds(cal));
    // Então (grade a partir de 06:00)
    expect(appointments).toEqual([
      { id: 'cedo', dayIndex: 0, topSlot: 2, spanSlots: 2 },
      { id: 'tarde', dayIndex: 0, topSlot: 52, spanSlots: 3 },
    ]);
  });
});
