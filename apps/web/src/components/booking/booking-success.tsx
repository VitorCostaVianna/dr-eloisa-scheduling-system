import { useEffect, useRef } from 'react';
import type { PublicBookingResponse } from '@sistema-agendamento/shared-types';
import { buttonVariants } from '@/components/ui/button';
import { minutesBetween } from '@/lib/clinic-time';
import { cn } from '@/lib/utils';
import { BOOKING_LABELS, BOOKING_TEXTS } from './booking-texts';
import { SlotSummary } from './slot-summary';

export function BookingSuccess({ booking }: { booking: PublicBookingResponse }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // O formulário some: o foco vai para o resultado (e a tela rola até ele).
  useEffect(() => heading.current?.focus(), []);

  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">
          {BOOKING_LABELS.successHeading}
        </h2>
        <p>{BOOKING_TEXTS.awaitingApproval}</p>
        <p className="text-muted-foreground">O horário ainda não é uma consulta confirmada.</p>
      </div>
      <SlotSummary
        startAt={booking.startAt}
        detail={`${minutesBetween(booking.startAt, booking.endAt)} minutos`}
      />
      <div className="flex flex-col gap-3">
        <p>Guarde o link abaixo. É com ele que você cancela o pedido, se precisar.</p>
        {/* O token vai no fragmento (spec 10.4): não é enviado a servidor nenhum na navegação. */}
        <a
          href={`/cancelar#${booking.cancellationToken}`}
          className={cn(buttonVariants({ variant: 'outline' }), 'h-12 rounded-xl text-base')}
        >
          {BOOKING_LABELS.cancelLink}
        </a>
      </div>
    </section>
  );
}
