import type { PendingCountResponse } from '@sistema-agendamento/shared-types';
import { ApiError, apiServer } from '@/lib/api-server';
import { getCurrentUser } from '@/lib/auth';
import { DashboardNav } from '@/components/dashboard/nav';

export default async function DashboardLayout({ children }: LayoutProps<'/dashboard'>) {
  // Redireciona para /login se a sessão não for válida (a checagem real é da API).
  await getCurrentUser();
  // O contador é acessório: se falhar, o painel abre sem ele. O redirect do 401 segue adiante.
  const pendingCount = await apiServer<PendingCountResponse>('/appointments/pending/count')
    .then((body) => body.count)
    .catch((error: unknown) => {
      if (error instanceof ApiError) return undefined;
      throw error;
    });

  return (
    <div className="flex flex-1 flex-col">
      <DashboardNav pendingCount={pendingCount} />
      <div className="flex flex-1 flex-col p-6">{children}</div>
    </div>
  );
}
