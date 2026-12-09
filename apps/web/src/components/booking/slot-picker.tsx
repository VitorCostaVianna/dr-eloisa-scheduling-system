import type { PublicProcedureDto } from '@sistema-agendamento/shared-types';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { formatClinicDate, formatClinicTime } from '@/lib/clinic-time';
import { cn } from '@/lib/utils';
import { BOOKING_LABELS, BOOKING_TEXTS } from './booking-texts';
import type { Availability } from './use-availability';

export const SECTION_TITLE = 'text-lg font-semibold tracking-tight';

// Alvo de toque de pelo menos 44px; o escolhido fica em tinta cheia.
const CHOICE =
  'rounded-xl border border-input bg-background transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground';

export function ProcedurePicker({
  procedures,
  value,
  disabled,
  onChange,
}: {
  procedures: PublicProcedureDto[];
  value: string | null;
  disabled: boolean;
  onChange: (serviceId: string | null) => void;
}) {
  const options = [
    { id: null, label: BOOKING_LABELS.noProcedure },
    ...procedures.map((p) => ({ id: p.id, label: `${p.name} (${p.durationMinutes} min)` })),
  ];
  return (
    <section className="flex flex-col gap-3">
      <h2 id="booking-procedure" className={SECTION_TITLE}>
        {BOOKING_LABELS.procedureGroup}
      </h2>
      <div role="radiogroup" aria-labelledby="booking-procedure" className="flex flex-col gap-2">
        {options.map((option) => (
          <label
            key={option.id ?? ''}
            className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-input px-4 py-2 has-checked:border-primary has-checked:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
          >
            <input
              type="radio"
              name="serviceId"
              className="size-4 shrink-0 accent-primary"
              checked={value === option.id}
              disabled={disabled}
              onChange={() => onChange(option.id)}
            />
            <span className="min-w-0 break-words">{option.label}</span>
          </label>
        ))}
      </div>
    </section>
  );
}

/** "segunda-feira," em cima e "9 de novembro" embaixo, sem mudar o texto lido. */
function DayLabel({ date }: { date: string }) {
  const [weekday, ...rest] = formatClinicDate(date).split(' ');
  return (
    <>
      <span className="block text-sm opacity-80">{weekday}</span>{' '}
      <span className="block font-semibold">{rest.join(' ')}</span>
    </>
  );
}

export function SlotPicker({
  availability,
  selectedDate,
  selectedStart,
  disabled,
  onDate,
  onStart,
  onRetry,
}: {
  availability: Availability;
  selectedDate: string | null;
  selectedStart: string | null;
  disabled: boolean;
  onDate: (date: string) => void;
  onStart: (startAt: string) => void;
  onRetry: () => void;
}) {
  if (availability.status === 'loading') {
    return (
      <p role="status" className="min-h-24 text-muted-foreground">
        {BOOKING_TEXTS.loadingTimes}
      </p>
    );
  }
  if (availability.status === 'error') {
    return (
      <div className="flex flex-col items-start gap-3">
        <Alert variant="destructive">
          <AlertDescription>{availability.message}</AlertDescription>
        </Alert>
        <Button type="button" variant="outline" className="h-11 px-4" onClick={onRetry}>
          {BOOKING_LABELS.retryLoad}
        </Button>
      </div>
    );
  }
  const day = availability.days.find((d) => d.date === selectedDate) ?? availability.days[0];
  if (!day) return <p className="text-muted-foreground">{BOOKING_TEXTS.noTimes}</p>;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* Faixa que rola de lado: o dia cortado na borda mostra que há mais. */}
      <div
        role="group"
        aria-label={BOOKING_LABELS.daysGroup}
        className="-mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 pt-1 pb-3"
      >
        {availability.days.map(({ date }) => (
          <button
            key={date}
            type="button"
            aria-pressed={date === day.date}
            disabled={disabled}
            onClick={() => onDate(date)}
            className={cn(CHOICE, 'w-40 shrink-0 snap-start px-3 py-2 text-left')}
          >
            <DayLabel date={date} />
          </button>
        ))}
      </div>
      <div
        role="group"
        aria-label={BOOKING_LABELS.timesGroup}
        className="grid grid-cols-3 gap-2 sm:grid-cols-4"
      >
        {day.starts.map((startAt) => (
          <button
            key={startAt}
            type="button"
            aria-pressed={startAt === selectedStart}
            disabled={disabled}
            onClick={() => onStart(startAt)}
            className={cn(CHOICE, 'h-12 font-medium tabular-nums')}
          >
            {formatClinicTime(startAt)}
          </button>
        ))}
      </div>
    </div>
  );
}
