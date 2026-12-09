import type { Metadata } from 'next';
import { CancelByLink } from '@/components/cancellation/cancel-by-link';
import { CANCELLATION_LABELS } from '@/components/cancellation/cancellation-texts';

export const metadata: Metadata = { title: 'Cancelar agendamento — Dra. Eloísa Paiva' };

// Estática: o token está no fragmento, que não chega ao servidor (spec 10.4).
export default function CancelarPage() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 px-4 py-8">
      <h1 className="text-3xl font-semibold tracking-tight">{CANCELLATION_LABELS.pageHeading}</h1>
      <CancelByLink />
    </main>
  );
}
