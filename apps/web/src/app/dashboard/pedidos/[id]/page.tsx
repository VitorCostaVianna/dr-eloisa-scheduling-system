import Link from 'next/link';
import type { PendingAppointmentDto, ProcedureDto } from '@sistema-agendamento/shared-types';
import { ApiError, apiServer } from '@/lib/api-server';
import { AppointmentDetail } from '@/components/appointments/appointment-detail';
import { PendingDeadline } from '@/components/pending/pending-deadline';
import { PENDING_LABELS } from '@/components/pending/pending-texts';

// Prazo e procedimentos são acessórios ao detalhe: se a leitura falhar, o pedido ainda abre.
function emptyOnApiError(error: unknown): never[] {
  if (error instanceof ApiError) return [];
  throw error;
}

export default async function PedidoPage({ params }: PageProps<'/dashboard/pedidos/[id]'>) {
  const { id } = await params;
  const [pending, procedures] = await Promise.all([
    apiServer<PendingAppointmentDto[]>('/appointments/pending').catch(emptyOnApiError),
    apiServer<ProcedureDto[]>('/procedures').catch(emptyOnApiError),
  ]);
  // Decidido ou vencido sai da lista: não há prazo a mostrar.
  const request = pending.find((item) => item.id === id);
  return (
    <main className="flex max-w-lg flex-col gap-4">
      <Link href="/dashboard/pedidos" className="text-sm underline">
        {PENDING_LABELS.backToList}
      </Link>
      <h1 className="text-2xl font-semibold">{PENDING_LABELS.detailHeading}</h1>
      {request && <PendingDeadline deadline={request.deadline} now={new Date().toISOString()} />}
      <AppointmentDetail
        key={id}
        appointmentId={id}
        procedures={procedures.filter((p) => p.active)}
      />
    </main>
  );
}
