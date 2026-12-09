import type { PendingAppointmentDto } from '@sistema-agendamento/shared-types';
import { apiServer } from '@/lib/api-server';
import { PendingList } from '@/components/pending/pending-list';
import { PENDING_LABELS } from '@/components/pending/pending-texts';

export default async function PedidosPage() {
  const items = await apiServer<PendingAppointmentDto[]>('/appointments/pending');
  return (
    <main className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{PENDING_LABELS.pageHeading}</h1>
      <PendingList items={items} now={new Date().toISOString()} />
    </main>
  );
}
