import { getCurrentUser } from '@/lib/auth';
import { DashboardNav } from '@/components/dashboard/nav';
import { FailedNotificationsNotice } from '@/components/dashboard/failed-notifications-notice';

export default async function DashboardLayout({ children }: LayoutProps<'/dashboard'>) {
  // Redireciona para /login se a sessão não for válida (a checagem real é da API).
  await getCurrentUser();

  // A contagem de pedidos é lida só pelo menu, no navegador: lê-la também aqui dobrava o
  // consumo do limite de requisições da rota a cada carga de página.
  return (
    <div className="flex flex-1 flex-col">
      <DashboardNav />
      <FailedNotificationsNotice />
      <div className="flex flex-1 flex-col p-6">{children}</div>
    </div>
  );
}
