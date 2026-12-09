import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { PublicProcedureDto } from '@sistema-agendamento/shared-types';
import { BookingWidget } from '@/components/booking/booking-widget';
import { publicFetch } from '@/lib/public-fetch';

export const metadata: Metadata = { title: 'Agendar consulta — Dra. Eloísa Paiva' };

/** `null` = a lista não veio; o pedido continua possível sem procedimento (RN-10). */
async function loadProcedures(): Promise<PublicProcedureDto[] | null> {
  try {
    const res = await publicFetch('/public/procedures', {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? ((await res.json()) as PublicProcedureDto[]) : null;
  } catch {
    return null;
  }
}

export default async function AgendarPage() {
  // Lê a API: nunca pré-renderizar no build (guia §7.2).
  await connection();
  const procedures = await loadProcedures();
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 px-4 py-8">
      <div className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight text-balance">
          Agende sua consulta com a Dra. Eloísa Paiva
        </h1>
        <p className="text-muted-foreground">
          Escolha um horário e envie seus dados. A consulta só fica marcada depois da aprovação.
        </p>
      </div>
      {procedures === null && (
        <p role="status" className="rounded-xl bg-muted px-4 py-3 text-sm">
          Não foi possível carregar a lista de procedimentos. Recarregue a página ou siga sem
          escolher um.
        </p>
      )}
      <BookingWidget procedures={procedures ?? []} />
    </main>
  );
}
