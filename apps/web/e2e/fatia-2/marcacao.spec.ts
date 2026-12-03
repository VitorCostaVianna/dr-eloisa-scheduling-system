import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { addDays, todayInClinic, weekStartOf } from "../../src/lib/clinic-time";
import {
  deleteAppointmentsByContactName,
  deletePatientByPhone,
  deleteProceduresByName,
  insertProcedure,
} from "../support/db";
import { loginAsDentist } from "../support/login";
import {
  boxOf,
  clickSlot,
  dayColumn,
  expectInsideColumn,
  expectSpan,
  lineY,
  PX,
} from "../support/week-grid";

// Camada P. Tarefa 10 da fatia 2 (diálogo de marcação direta).
// O e2e web roda com o relógio real (a API não aceita início no passado, RN-35): a semana é
// sempre a PRÓXIMA semana a partir de hoje, nunca uma data fixa. Sessão reaproveitada
// (loginAsDentist) por causa do throttle de login (5/min).
const NEXT_MONDAY = addDays(weekStartOf(todayInClinic()), 7);
const NEXT_SATURDAY = addDays(NEXT_MONDAY, 5);
// Telefone literal do CA-2.1; o paciente é apagado antes e depois (premissa "telefone novo").
const MARIA_PHONE_E164 = "+5511988887777";

/** Telefone móvel BR aleatório no formato da tela, para não reaproveitar paciente de outra execução. */
function randomMobile(): string {
  const n = String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  return `(31) 9${n.slice(0, 4)}-${n.slice(4)}`;
}

test.describe("[RN-30] marcação direta pela grade", () => {
  // CA-2.1: Dado telefone novo, quando a dentista marca "Maria", `(11) 98888-7777`, sem
  // e-mail, segunda 09/11 10:00, procedimento de 30 min, então existe um `Patient` com
  // telefone `+5511988887777` e e-mail nulo, e um agendamento `CONFIRMED`, `source = DENTIST`,
  // 10:00–10:30, `confirmedAt` preenchido, `cancellationToken` nulo.
  // (Camada P: a segunda é a da próxima semana; o estado no banco é coberto pela API, Tarefa 4.)
  test("[CA-2.1] clique na segunda 10:00, Maria, (11) 98888-7777, procedimento de 30 min: bloco CONFIRMED na coluna de segunda, 10:00–10:30", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = randomUUID().slice(0, 8);
    const maria = `Maria ${tag}`;
    const procedureName = `E2E Limpeza ${tag}`;
    try {
      // Dado telefone novo (nenhum paciente +5511988887777 de outra execução), um
      // procedimento ativo de 30 min e a agenda da próxima semana
      deletePatientByPhone(MARIA_PHONE_E164);
      insertProcedure(procedureName, 30);
      await loginAsDentist(page);
      await page.goto(`/dashboard/agenda?semana=${NEXT_MONDAY}`);

      // Quando clica na segunda às 10:00
      await clickSlot(page, NEXT_MONDAY, "10:00");
      const dialog = page.getByRole("dialog", { name: "Novo agendamento" });
      await expect(dialog).toBeVisible();
      // Então o diálogo abre com a data e a hora do clique
      await expect(dialog.getByLabel("Data", { exact: true })).toHaveValue(NEXT_MONDAY);
      await expect(dialog.getByLabel("Hora", { exact: true })).toHaveValue("10:00");

      // E quando preenche telefone, nome e o procedimento de 30 min, sem e-mail, e salva
      await dialog.getByLabel("Telefone", { exact: true }).fill("(11) 98888-7777");
      await dialog.getByLabel("Nome", { exact: true }).fill(maria);
      await dialog.getByRole("combobox", { name: "Procedimento" }).click();
      await page.getByRole("option", { name: `${procedureName} (30 min)` }).click();
      await expect(dialog.getByLabel("Duração (minutos)", { exact: true })).toHaveValue("30");
      await dialog.getByRole("button", { name: "Salvar" }).click();

      // Então o diálogo fecha e o bloco "Maria" CONFIRMED aparece na coluna de segunda,
      // de 10:00 a 10:30
      await expect(dialog).toHaveCount(0);
      const mondayCol = await boxOf(dayColumn(page, NEXT_MONDAY), "coluna de segunda");
      const block = dayColumn(page, NEXT_MONDAY)
        .locator('[data-status="CONFIRMED"]')
        .filter({ hasText: maria });
      const blockBox = await boxOf(block, "bloco de Maria");
      expectInsideColumn(blockBox, mondayCol, "bloco de Maria");
      await expect(block).toContainText(/10:00\s?–\s?10:30/);
      await expect(block).toContainText(procedureName);
      const ten = await lineY(page, "10:00");
      expect(
        Math.abs(blockBox.y - ten),
        `topo do bloco (${blockBox.y}) vs linha de 10:00 (${ten})`,
      ).toBeLessThanOrEqual(PX);
      await expectSpan(page, blockBox, "10:00", "10:30", "bloco de Maria");
    } finally {
      deleteAppointmentsByContactName(maria);
      deleteProceduresByName(procedureName);
      deletePatientByPhone(MARIA_PHONE_E164);
    }
  });
});

test.describe("[RN-34] encaixe na tela", () => {
  // CA-2.5: Dado segunda 09/11, quando ela marca às 11:30 (almoço), às 07:00, às 17:30, num
  // sábado, em 20/11 (feriado) ou dentro de um bloqueio, então é aceito (encaixe, RN-34) e a
  // tela mostrou o aviso correspondente antes de salvar.
  // (Camada P: o caso do sábado, no sábado da próxima semana; os demais ficam no Vitest.)
  test("[CA-2.5] sábado 10:00: \"Fora do horário de atendimento\" antes de salvar; salvo, o bloco aparece no sábado", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = randomUUID().slice(0, 8);
    const name = `Encaixe ${tag}`;
    try {
      // Dado a agenda da próxima semana
      await loginAsDentist(page);
      await page.goto(`/dashboard/agenda?semana=${NEXT_MONDAY}`);

      // Quando clica no sábado às 10:00 e preenche nome e telefone (sem procedimento)
      await clickSlot(page, NEXT_SATURDAY, "10:00");
      const dialog = page.getByRole("dialog", { name: "Novo agendamento" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel("Data", { exact: true })).toHaveValue(NEXT_SATURDAY);
      await expect(dialog.getByLabel("Hora", { exact: true })).toHaveValue("10:00");
      await dialog.getByLabel("Telefone", { exact: true }).fill(randomMobile());
      await dialog.getByLabel("Nome", { exact: true }).fill(name);

      // Então o aviso aparece ANTES de salvar, e "Salvar" continua habilitado
      const warnings = dialog.getByRole("list", { name: "Avisos do horário" });
      await expect(warnings.getByText("Fora do horário de atendimento", { exact: true })).toBeVisible();
      const save = dialog.getByRole("button", { name: "Salvar" });
      await expect(save).toBeEnabled();

      // Quando salva
      await save.click();

      // Então é aceito: o diálogo fecha e o bloco aparece na coluna de sábado, às 10:00
      await expect(dialog).toHaveCount(0);
      const saturdayCol = await boxOf(dayColumn(page, NEXT_SATURDAY), "coluna de sábado");
      const block = dayColumn(page, NEXT_SATURDAY)
        .locator('[data-status="CONFIRMED"]')
        .filter({ hasText: name });
      const blockBox = await boxOf(block, "bloco do sábado");
      expectInsideColumn(blockBox, saturdayCol, "bloco do sábado");
      const ten = await lineY(page, "10:00");
      expect(
        Math.abs(blockBox.y - ten),
        `topo do bloco (${blockBox.y}) vs linha de 10:00 (${ten})`,
      ).toBeLessThanOrEqual(PX);
    } finally {
      deleteAppointmentsByContactName(name);
    }
  });
});
