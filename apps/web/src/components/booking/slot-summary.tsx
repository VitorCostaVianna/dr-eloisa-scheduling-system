import { formatClinicDate, formatClinicTime, localDateOf } from '@/lib/clinic-time';

/** O horário do pedido, escrito por extenso: aparece antes do envio e na confirmação. */
export function SlotSummary({ startAt, detail }: { startAt: string; detail: string }) {
  return (
    <div className="rounded-2xl bg-primary px-5 py-4 text-primary-foreground">
      <div data-testid="chosen-slot">
        <p className="text-base first-letter:uppercase">{formatClinicDate(localDateOf(startAt))}</p>
        <p className="text-5xl font-semibold tracking-tight tabular-nums">
          {formatClinicTime(startAt)}
        </p>
      </div>
      <p className="mt-1 text-sm break-words opacity-80">{detail}</p>
    </div>
  );
}
