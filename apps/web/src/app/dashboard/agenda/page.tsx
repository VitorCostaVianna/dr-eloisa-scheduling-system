import type { CalendarResponse, ProcedureDto } from "@sistema-agendamento/shared-types";
import { ApiError, apiServer } from "@/lib/api-server";
import { addDays, todayInClinic } from "@/lib/clinic-time";
import { parseWeekStart } from "@/lib/week-param";
import { WeekView } from "@/components/calendar/week-view";
import {
  AppointmentDialogProvider,
  NewAppointmentButton,
} from "@/components/appointments/appointment-dialog";

export default async function AgendaPage({
  searchParams,
}: PageProps<"/dashboard/agenda">) {
  const { semana } = await searchParams;
  const weekStart = parseWeekStart(semana, todayInClinic());
  const [calendar, procedures] = await Promise.all([
    apiServer<CalendarResponse>(
      `/calendar?from=${weekStart}&to=${addDays(weekStart, 6)}`,
    ),
    // Procedimento é opcional na marcação: se a lista falhar, a agenda continua e o diálogo
    // oferece só "Sem procedimento". Só o ApiError é engolido; o redirect do 401 segue adiante.
    apiServer<ProcedureDto[]>("/procedures").catch((error: unknown) => {
      if (error instanceof ApiError) return [];
      throw error;
    }),
  ]);
  // A marcação só oferece procedimentos ativos (a API recusa inativo com 422).
  const activeProcedures = procedures.filter((p) => p.active);
  return (
    <AppointmentDialogProvider procedures={activeProcedures}>
      <main className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">Agenda</h1>
          <NewAppointmentButton />
        </div>
        <WeekView calendar={calendar} weekStart={weekStart} />
      </main>
    </AppointmentDialogProvider>
  );
}
