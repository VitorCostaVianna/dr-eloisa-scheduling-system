import { expect, type Locator, type Page } from "@playwright/test";
import { formatClinicDate } from "../../src/lib/clinic-time";

// Medidas da grade da visão semanal (mesma lógica do e2e/fatia-2/agenda.spec.ts da Tarefa 9).

export const PX = 2; // tolerância de alinhamento (brief: 2 px)

export type Box = { x: number; y: number; width: number; height: number };

/** Coluna do dia: `role="list"` nomeada pelo cabeçalho (id = data). */
export const dayColumn = (page: Page, date: string) =>
  page.getByRole("list", { name: formatClinicDate(date), exact: true });

export async function boxOf(locator: Locator, what: string): Promise<Box> {
  await expect(locator, `${what}: visível`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${what}: boundingBox`).not.toBeNull();
  return box!;
}

/** Topo do rótulo "HH:00" da régua de horas (fora dos agendamentos). */
export async function hourLineY(page: Page, hour: number): Promise<number> {
  const text = `${String(hour).padStart(2, "0")}:00`;
  const candidates = page
    .getByRole("region", { name: "Agenda semanal" })
    .getByText(text, { exact: true });
  await expect(candidates.first(), `rótulo ${text} da régua`).toBeVisible();
  const tops = await candidates.evaluateAll((els) =>
    els
      .filter((el) => !el.closest("[data-status]"))
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => r.top),
  );
  expect(tops, `rótulo ${text} da régua: um só, visível`).toHaveLength(1);
  return tops[0];
}

/** y da linha de `hh:mm`, interpolado entre os rótulos de hora (a grade é linear). */
export async function lineY(page: Page, hhmm: string): Promise<number> {
  const [h, m] = hhmm.split(":").map(Number);
  const y0 = await hourLineY(page, h);
  if (m === 0) return y0;
  const y1 = await hourLineY(page, h + 1);
  return y0 + ((y1 - y0) * m) / 60;
}

export function expectInsideColumn(box: Box, column: Box, what: string) {
  const inside =
    box.x >= column.x - PX &&
    box.x + box.width <= column.x + column.width + PX &&
    box.y >= column.y - PX &&
    box.y + box.height <= column.y + column.height + PX;
  expect(
    inside,
    `${what} dentro da coluna (${JSON.stringify(box)} em ${JSON.stringify(column)})`,
  ).toBe(true);
}

/** Topo e base do bloco alinhados às linhas `from` e `to`. */
export async function expectSpan(page: Page, box: Box, from: string, to: string, what: string) {
  const top = await lineY(page, from);
  const bottom = await lineY(page, to);
  expect(Math.abs(box.y - top), `${what}: topo ${box.y} vs linha ${from} ${top}`).toBeLessThanOrEqual(PX);
  expect(
    Math.abs(box.y + box.height - bottom),
    `${what}: base ${box.y + box.height} vs linha ${to} ${bottom}`,
  ).toBeLessThanOrEqual(PX);
}

/**
 * Clica na área livre da coluna do dia (WeekSlotPicker, `[data-slot-picker=<data>]`) logo
 * abaixo da linha `hhmm` (3 px: dentro do slot de 15 min, arredondado para baixo).
 */
export async function clickSlot(page: Page, date: string, hhmm: string): Promise<void> {
  const picker = page.locator(`[data-slot-picker="${date}"]`);
  const pickerBox = await picker.boundingBox();
  expect(pickerBox, `slot picker de ${date}: boundingBox`).not.toBeNull();
  const y = (await lineY(page, hhmm)) - pickerBox!.y + 3;
  await picker.click({ position: { x: pickerBox!.width / 2, y } });
}
