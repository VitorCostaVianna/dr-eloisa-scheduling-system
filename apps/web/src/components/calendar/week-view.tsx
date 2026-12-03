import Link from "next/link";
import type {
  CalendarAppointmentDto,
  CalendarResponse,
} from "@sistema-agendamento/shared-types";
import { addDays, formatClinicDate, formatTimeRange } from "@/lib/clinic-time";
import { buttonVariants } from "@/components/ui/button";
import {
  gridBounds,
  layoutWeek,
  SLOT_MINUTES,
  type PositionedItem,
} from "./week-layout";
import { AppointmentBlockTrigger } from "./appointment-block-trigger";
import { WeekSlotPicker } from "./week-slot-picker";

export interface WeekViewProps {
  calendar: CalendarResponse;
  /** Segunda-feira da semana exibida, 'YYYY-MM-DD'. */
  weekStart: string;
}

const SLOT_REM = 1.25;

const STATUS_STYLE: Record<CalendarAppointmentDto["status"], string> = {
  PENDING: "border-dashed border-amber-500 bg-amber-50 text-amber-950",
  CONFIRMED: "border-solid border-emerald-600 bg-emerald-50 text-emerald-950",
  COMPLETED: "border-solid border-slate-400 bg-slate-100 text-slate-700",
  NO_SHOW: "border-solid border-rose-500 bg-rose-50 text-rose-950",
};

const HATCH =
  "repeating-linear-gradient(45deg, transparent 0 6px, rgba(100,116,139,0.25) 6px 8px)";

const STATUS_LABEL: Record<CalendarAppointmentDto["status"], string> = {
  PENDING: "pendente de confirmação",
  CONFIRMED: "confirmado",
  COMPLETED: "concluído",
  NO_SHOW: "faltou",
};

/** 'segunda-feira, 7 de dezembro' -> '7 de dezembro' (+ ano quando pedido). */
const dayMonth = (date: string, withYear: boolean) =>
  `${formatClinicDate(date).split(", ")[1]}${withYear ? ` de ${date.slice(0, 4)}` : ""}`;

// `gridColumn: 1` é obrigatório: sem ele o auto-placement manda itens que sobrepõem linhas
// para colunas implícitas novas, deslocando e estreitando o item.
const rowOf = (item: PositionedItem) => ({
  gridColumn: 1,
  gridRow: `${item.topSlot + 1} / span ${item.spanSlots}`,
});

/**
 * Sem estado nem handlers, então é Server Component; a navegação são links. O clique na grade
 * fica no WeekSlotPicker (client) e o clique num agendamento no AppointmentBlockTrigger (client);
 * os dois só agem dentro do AppointmentDialogProvider.
 */
export function WeekView({ calendar, weekStart }: WeekViewProps) {
  const { firstMinute, lastMinute } = gridBounds(calendar);
  const rows = `repeat(${(lastMinute - firstMinute) / SLOT_MINUTES}, ${SLOT_REM}rem)`;
  const { bands, blocks, appointments } = layoutWeek(calendar, {
    firstMinute,
    lastMinute,
  });
  // Feriado fechado não tem atendimento, embora a API mande as faixas (CA-2.24).
  const openBands = bands.filter((b) => {
    const { holiday } = calendar.days[b.dayIndex];
    return !holiday || holiday.overridden;
  });
  const appointmentById = new Map(calendar.appointments.map((a) => [a.id, a]));
  const blockById = new Map(calendar.blocks.map((b) => [b.id, b]));
  const hours = Array.from(
    { length: (lastMinute - firstMinute) / 60 },
    (_, i) => firstMinute / 60 + i,
  );
  const linkClass = buttonVariants({ variant: "outline", size: "sm" });

  return (
    <section aria-label="Agenda semanal" className="flex flex-col gap-3">
      <nav aria-label="Semana" className="flex flex-wrap items-center gap-3">
        <Link href={`?semana=${addDays(weekStart, -7)}`} className={linkClass}>
          Semana anterior
        </Link>
        <span className="font-medium">
          {dayMonth(
            weekStart,
            weekStart.slice(0, 4) !== addDays(weekStart, 6).slice(0, 4),
          )}{" "}
          a {dayMonth(addDays(weekStart, 6), true)}
        </span>
        <Link href={`?semana=${addDays(weekStart, 7)}`} className={linkClass}>
          Próxima semana
        </Link>
      </nav>

      <div className="overflow-x-auto">
        <div className="grid min-w-[52rem] grid-cols-[3rem_repeat(7,minmax(0,1fr))] gap-x-1">
          <div />
          {calendar.days.map((day) => (
            <div key={day.date} className="flex flex-col gap-0.5 pb-2 text-sm">
              <span id={day.date} className="font-medium">
                {formatClinicDate(day.date)}
              </span>
              {day.holiday && (
                <span className="text-xs text-muted-foreground">
                  {/* "— atendendo" é o texto do CA-1.23; "(desbloqueado)" deixa explícito o desbloqueio (CA-2.15). */}
                  {`${day.holiday.name} — ${day.holiday.overridden ? "atendendo (desbloqueado)" : "fechado"}`}
                </span>
              )}
            </div>
          ))}

          <div className="grid" style={{ gridTemplateRows: rows }}>
            {hours.map((h, i) => (
              <span
                key={h}
                className="text-xs text-muted-foreground"
                style={{ gridRow: `${i * 4 + 1} / span 4` }}
              >
                {String(h).padStart(2, "0")}:00
              </span>
            ))}
          </div>
          {calendar.days.map((day, dayIndex) => (
            // O wrapper relativo hospeda o slot picker (Client Component) ao lado da lista,
            // sem mudar os filhos da coluna nem tornar a WeekView client.
            <div key={day.date} className="relative">
              <div
                role="list"
                aria-labelledby={day.date}
                className="grid rounded border bg-background"
                style={{
                  gridTemplateRows: rows,
                  gridTemplateColumns: "minmax(0,1fr)",
                }}
              >
                {openBands
                  .filter((b) => b.dayIndex === dayIndex)
                  .map((b) => (
                    <div
                      key={b.id}
                      data-kind="working-hours"
                      className="bg-sky-50"
                      style={rowOf(b)}
                      aria-hidden="true"
                    />
                  ))}
                {blocks
                  .filter((b) => b.dayIndex === dayIndex)
                  .map((b, i) => {
                    const reason = blockById.get(b.id)?.reason;
                    return (
                      <div
                        key={`${b.id}-${i}`}
                        role="listitem"
                        className="overflow-hidden px-1 text-xs text-slate-700"
                        style={{ ...rowOf(b), backgroundImage: HATCH }}
                      >
                        Bloqueado{reason ? `: ${reason}` : ""}
                      </div>
                    );
                  })}
                {appointments
                  .filter((a) => a.dayIndex === dayIndex)
                  .map((a, i) => {
                    const dto = appointmentById.get(a.id);
                    if (!dto) return null;
                    return (
                      <div
                        key={`${a.id}-${i}`}
                        role="listitem"
                        data-status={dto.status}
                        data-appointment-id={dto.id}
                        className={`relative z-10 m-px flex min-w-0 flex-col overflow-hidden rounded border px-1 text-xs leading-4 ${STATUS_STYLE[dto.status]}`}
                        style={rowOf(a)}
                      >
                        {/* Um agendamento de 30 min tem altura para duas linhas, e a coluna chega a
                          ~6rem úteis (grid em 52rem). Por isso as linhas não quebram e cada uma
                          define quem cede espaço: na 1ª o horário fica inteiro e o "Pendente"
                          trunca (a borda tracejada também marca o pendente); na 2ª os selos de
                          RN-45/RN-46 vêm primeiro e ficam inteiros, e nome e procedimento truncam
                          (o nome completo fica no title do botão que cobre o bloco). */}
                        <span className="flex min-w-0 items-center gap-1">
                          <span className="shrink-0 font-medium">
                            {formatTimeRange(dto.startAt, dto.endAt)}
                          </span>
                          {/* Rótulo visível: o pendente não pode depender só da borda (CA-2.15). O
                            sr-only continua dando o status completo ao leitor de tela. */}
                          {dto.status === "PENDING" && (
                            <span
                              aria-hidden="true"
                              className="min-w-0 truncate rounded bg-amber-200 px-1 font-semibold"
                            >
                              Pendente
                            </span>
                          )}
                          <span className="sr-only">
                            {STATUS_LABEL[dto.status]}
                          </span>
                        </span>
                        <span className="flex min-w-0 items-center gap-1">
                          {dto.onHoliday && (
                            <span className="shrink-0 whitespace-nowrap font-semibold">
                              em feriado
                            </span>
                          )}
                          {dto.outsideWorkingHours && (
                            <span className="shrink-0 whitespace-nowrap font-semibold">
                              fora do horário
                            </span>
                          )}
                          <span className="min-w-0 truncate font-medium">
                            {dto.contactName}
                          </span>
                          <span className="min-w-0 truncate">
                            {dto.procedureName ?? "Sem procedimento"}
                          </span>
                        </span>
                        {/* Só o botão é client: o bloco segue renderizado no servidor. Ele cobre
                          o bloco e recebe o hover, por isso o title (nome inteiro) fica nele. */}
                        <AppointmentBlockTrigger
                          appointmentId={dto.id}
                          summary={`${formatTimeRange(dto.startAt, dto.endAt)}, ${dto.contactName}, ${dto.procedureName ?? "Sem procedimento"}`}
                        />
                      </div>
                    );
                  })}
              </div>
              <WeekSlotPicker
                date={day.date}
                firstMinute={firstMinute}
                lastMinute={lastMinute}
              />
            </div>
          ))}
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        Horários de Brasília. Fundo azul: horário de atendimento. Hachurado:
        bloqueio. Borda tracejada e rótulo “Pendente”: pendente de confirmação.
      </p>
    </section>
  );
}
