import { manualSlotWarnings } from './manual-slot-warnings';
import { DEFAULT_WEEKLY_HOURS } from './default-working-hours';
import { holidaysForDates } from './holidays';
import { addMinutes } from './intervals';
import { CLINIC_TIME_ZONE } from '../../common/time/clinic-time';
import { clinicInstant } from '../../../test/support/clock';

const tz = CLINIC_TIME_ZONE;

function slot(start: string, minutes = 30) {
  const s = clinicInstant(start);
  return { start: s, end: addMinutes(s, minutes) };
}

describe('[RN-34] encaixe avisa mas permite', () => {
  const noHolidays = new Map<string, string>();
  const noOverrides = new Set<string>();

  it.each([
    ['seg 09/11 11:30 (entre as faixas)', '2026-11-09 11:30'],
    ['seg 09/11 07:00 (antes da abertura)', '2026-11-09 07:00'],
    ['seg 09/11 17:30 (depois do fechamento)', '2026-11-09 17:30'],
    ['sáb 14/11 10:00 (dia sem faixa)', '2026-11-14 10:00'],
    ['seg 09/11 10:45 (atravessa o fim da faixa)', '2026-11-09 10:45'],
  ])('[CA-2.5] %s: fora do horário', (_label, start) => {
    expect(
      manualSlotWarnings({
        interval: slot(start),
        weeklyHours: DEFAULT_WEEKLY_HOURS,
        blocks: [],
        holidays: noHolidays,
        overrides: noOverrides,
        timeZone: tz,
      }),
    ).toEqual([{ kind: 'OUTSIDE_WORKING_HOURS' }]);
  });

  it('[CA-2.5] sex 20/11 09:00 (Consciência Negra): aviso de feriado com o nome', () => {
    expect(
      manualSlotWarnings({
        interval: slot('2026-11-20 09:00'),
        weeklyHours: DEFAULT_WEEKLY_HOURS,
        blocks: [],
        holidays: holidaysForDates(['2026-11-20']),
        overrides: noOverrides,
        timeZone: tz,
      }),
    ).toEqual([
      {
        kind: 'HOLIDAY',
        holidayName: 'Dia Nacional de Zumbi e da Consciência Negra',
      },
    ]);
  });

  it('[CA-2.5] sex 20/11 09:00 com o feriado desbloqueado: sem aviso', () => {
    expect(
      manualSlotWarnings({
        interval: slot('2026-11-20 09:00'),
        weeklyHours: DEFAULT_WEEKLY_HOURS,
        blocks: [],
        holidays: holidaysForDates(['2026-11-20']),
        overrides: new Set(['2026-11-20']),
        timeZone: tz,
      }),
    ).toEqual([]);
  });

  it('[CA-2.5] seg 09/11 09:00 dentro do bloqueio 08:30–10:00: aviso de bloqueio', () => {
    const block = {
      id: 'blk-1',
      start: clinicInstant('2026-11-09 08:30'),
      end: clinicInstant('2026-11-09 10:00'),
      reason: 'Curso',
    };
    expect(
      manualSlotWarnings({
        interval: slot('2026-11-09 09:00'),
        weeklyHours: DEFAULT_WEEKLY_HOURS,
        blocks: [block],
        holidays: noHolidays,
        overrides: noOverrides,
        timeZone: tz,
      }),
    ).toEqual([
      {
        kind: 'IN_BLOCK',
        blockId: 'blk-1',
        reason: 'Curso',
        startAt: block.start,
        endAt: block.end,
      },
    ]);
  });

  it('[CA-2.5] seg 09/11 10:00 (bloqueio termina às 10:00, semiaberto): sem aviso', () => {
    expect(
      manualSlotWarnings({
        interval: slot('2026-11-09 10:00'),
        weeklyHours: DEFAULT_WEEKLY_HOURS,
        blocks: [
          {
            id: 'blk-1',
            start: clinicInstant('2026-11-09 08:30'),
            end: clinicInstant('2026-11-09 10:00'),
            reason: null,
          },
        ],
        holidays: noHolidays,
        overrides: noOverrides,
        timeZone: tz,
      }),
    ).toEqual([]);
  });

  it('[CA-2.5] bloqueio que começa exatamente no fim do encaixe (semiaberto): sem aviso', () => {
    expect(
      manualSlotWarnings({
        interval: slot('2026-11-09 09:00'),
        weeklyHours: DEFAULT_WEEKLY_HOURS,
        blocks: [
          {
            id: 'blk-1',
            start: clinicInstant('2026-11-09 09:30'),
            end: clinicInstant('2026-11-09 10:00'),
            reason: null,
          },
        ],
        holidays: noHolidays,
        overrides: noOverrides,
        timeZone: tz,
      }),
    ).toEqual([]);
  });

  it('ordem fixa: feriado, fora do horário, bloqueios por início', () => {
    // sex 20/11 11:00 é feriado e fora da faixa de sexta (08:00–10:30)
    const later = {
      id: 'late',
      start: clinicInstant('2026-11-20 11:00'),
      end: clinicInstant('2026-11-20 12:00'),
      reason: null,
    };
    const earlier = {
      id: 'early',
      start: clinicInstant('2026-11-20 10:45'),
      end: clinicInstant('2026-11-20 11:15'),
      reason: null,
    };
    const result = manualSlotWarnings({
      interval: slot('2026-11-20 11:00'),
      weeklyHours: DEFAULT_WEEKLY_HOURS,
      blocks: [later, earlier],
      holidays: holidaysForDates(['2026-11-20']),
      overrides: noOverrides,
      timeZone: tz,
    });
    expect(result.map((w) => w.kind)).toEqual([
      'HOLIDAY',
      'OUTSIDE_WORKING_HOURS',
      'IN_BLOCK',
      'IN_BLOCK',
    ]);
    expect(
      result.flatMap((w) => (w.kind === 'IN_BLOCK' ? [w.blockId] : [])),
    ).toEqual(['early', 'late']);
  });
});
