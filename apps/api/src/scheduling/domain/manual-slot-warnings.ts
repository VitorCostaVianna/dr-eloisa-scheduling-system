// RN-34: encaixe avisa mas permite.
import { localDateOf, type LocalDate } from '../../common/time/clinic-time';
import { isOnClosedHoliday, isOutsideWorkingHours } from './calendar-flags';
import type { WeeklyHoursRow } from './default-working-hours';
import { overlaps, type Interval } from './intervals';

export type ManualSlotWarning =
  | { kind: 'OUTSIDE_WORKING_HOURS' }
  | { kind: 'HOLIDAY'; holidayName: string }
  | {
      kind: 'IN_BLOCK';
      blockId: string;
      reason: string | null;
      startAt: Date;
      endAt: Date;
    };

export interface ManualSlotWarningsInput {
  interval: Interval;
  weeklyHours: readonly WeeklyHoursRow[];
  blocks: readonly {
    id: string;
    start: Date;
    end: Date;
    reason: string | null;
  }[];
  holidays: ReadonlyMap<LocalDate, string>;
  overrides: ReadonlySet<LocalDate>;
  timeZone: string;
}

/** Ordem fixa: HOLIDAY, OUTSIDE_WORKING_HOURS, IN_BLOCK (por startAt). */
export function manualSlotWarnings(
  i: ManualSlotWarningsInput,
): ManualSlotWarning[] {
  const warnings: ManualSlotWarning[] = [];
  const holidayName = i.holidays.get(localDateOf(i.interval.start, i.timeZone));
  if (
    holidayName !== undefined &&
    isOnClosedHoliday(i.interval.start, i.holidays, i.overrides, i.timeZone)
  ) {
    warnings.push({ kind: 'HOLIDAY', holidayName });
  }
  if (isOutsideWorkingHours(i.interval, i.weeklyHours, i.timeZone)) {
    warnings.push({ kind: 'OUTSIDE_WORKING_HOURS' });
  }
  const inBlocks = i.blocks
    .filter((b) => overlaps(i.interval, b))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  for (const b of inBlocks) {
    warnings.push({
      kind: 'IN_BLOCK',
      blockId: b.id,
      reason: b.reason,
      startAt: b.start,
      endAt: b.end,
    });
  }
  return warnings;
}
