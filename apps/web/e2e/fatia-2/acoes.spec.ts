import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { addDays, clinicLocalToIso, todayInClinic, weekStartOf } from "../../src/lib/clinic-time";
import { deleteAppointmentsByContactName, insertAppointment } from "../support/db";
import { loginAsDentist } from "../support/login";
import { boxOf, dayColumn, expectInsideColumn, expectSpan } from "../support/week-grid";

// Camada P. Tarefa 11 da fatia 2 (detalhe e ações do agendamento).
// Relógio real (a API recusa ações sobre agendamento que já começou): a semana é sempre a
// PRÓXIMA a partir de hoje. Dados com nome único por teste, apagados no `finally`. Sessão
// reaproveitada (loginAsDentist) por causa do throttle de login (5/min).
const NEXT_MONDAY = addDays(weekStartOf(todayInClinic()), 7);
const NEXT_TUESDAY = addDays(NEXT_MONDAY, 1);

/** Bloco do agendamento `name` na coluna do dia. */
const blockOf = (page: Page, date: string, name: string) =>
  dayColumn(page, date).locator("[data-appointment-id]").filter({ hasText: name });

/** Abre o detalhe clicando no bloco (botão "Abrir agendamento HH:mm–HH:mm"). */
async function openDetail(page: Page, date: string, name: string, range: string) {
  await blockOf(page, date, name).getByRole("button", { name: `Abrir agendamento ${range}` }).click();
  const dialog = page.getByRole("dialog", { name: "Agendamento", exact: true });
  await expect(dialog).toBeVisible();
  const detail = dialog.getByRole("region", { name: "Detalhe do agendamento" });
  await expect(detail.locator('[data-field="status"]')).toBeVisible();
  return { dialog, detail };
}

test.describe("[RN-31] remarcar pelo formulário", () => {
  // CA-2.6: Dado um `CONFIRMED` 09:00–09:30, quando ela o arrasta para 15:00, então ele fica
  // 15:00–15:30, continua `CONFIRMED`, e há exatamente um `AppointmentEvent` `rescheduled` com
  // início/fim de antes e depois. Dado que ela só estica para 15:00–16:15, então o evento é o
  // mesmo tipo `rescheduled`.
  // (Camada P, Decisão 7: arrastar fica fora da fatia; a remarcação é pelo formulário do
  // detalhe. O evento `rescheduled` é coberto pela API.)
  test("[CA-2.6] remarcar 09:00 → 15:00 pelo formulário: o bloco CONFIRMED fica na linha de 15:00–15:30", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const name = `Remarcar ${randomUUID().slice(0, 8)}`;
    try {
      // Dado um CONFIRMED 09:00–09:30 na terça da próxima semana
      insertAppointment({
        contactName: name,
        startAt: clinicLocalToIso(NEXT_TUESDAY, "09:00"),
        endAt: clinicLocalToIso(NEXT_TUESDAY, "09:30"),
        status: "CONFIRMED",
      });
      await loginAsDentist(page);
      await page.goto(`/dashboard/agenda?semana=${NEXT_MONDAY}`);
      await boxOf(blockOf(page, NEXT_TUESDAY, name), "bloco às 09:00");

      // Quando abre o detalhe, escolhe "Remarcar", muda a hora para 15:00 e salva
      const { dialog, detail } = await openDetail(page, NEXT_TUESDAY, name, "09:00–09:30");
      await dialog.getByRole("button", { name: "Remarcar" }).click();
      const form = dialog.getByRole("form", { name: "Remarcar agendamento" });
      await expect(form.getByLabel("Data", { exact: true })).toHaveValue(NEXT_TUESDAY);
      await expect(form.getByLabel("Hora", { exact: true })).toHaveValue("09:00");
      await expect(form.getByLabel("Duração (minutos)", { exact: true })).toHaveValue("30");
      await form.getByLabel("Hora", { exact: true }).fill("15:00");
      const save = form.getByRole("button", { name: "Salvar" });
      await expect(save).toBeEnabled(); // a prévia do novo intervalo libera o "Salvar"
      await save.click();

      // Então o detalhe mostra 15:00–15:30, ainda "Confirmado"
      await expect(detail.locator('[data-field="time"]')).toContainText(/15:00\s?–\s?15:30/);
      await expect(detail.locator('[data-field="status"]')).toHaveText("Confirmado");

      // E, fechado o diálogo, o bloco CONFIRMED está na coluna de terça, de 15:00 a 15:30
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      const block = blockOf(page, NEXT_TUESDAY, name);
      await expect(block).toHaveCount(1);
      await expect(block).toHaveAttribute("data-status", "CONFIRMED");
      await expect(block).toContainText(/15:00\s?–\s?15:30/);
      const column = await boxOf(dayColumn(page, NEXT_TUESDAY), "coluna de terça");
      const blockBox = await boxOf(block, "bloco remarcado");
      expectInsideColumn(blockBox, column, "bloco remarcado");
      await expectSpan(page, blockBox, "15:00", "15:30", "bloco remarcado");
    } finally {
      deleteAppointmentsByContactName(name);
    }
  });
});

test.describe("[RN-32] cancelar pela dentista", () => {
  // CA-2.9: Dado um `CONFIRMED` futuro, quando ela cancela, então `CANCELLED`, `cancelledBy =
  // DENTIST`, `cancelReason = DENTIST`, `closedAt` preenchido, e o horário volta a ficar livre
  // no motor. Dado um `CONFIRMED` que já começou, cancelar é recusado.
  // (Camada P: o bloco some da semana; os campos e a recusa são cobertos pela API.)
  test("[CA-2.9] cancelar um CONFIRMED futuro: o detalhe mostra \"Cancelado\" e o bloco some da semana", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const name = `Cancelar ${randomUUID().slice(0, 8)}`;
    try {
      // Dado um CONFIRMED futuro (terça da próxima semana, 09:00–09:30), visível na grade
      insertAppointment({
        contactName: name,
        startAt: clinicLocalToIso(NEXT_TUESDAY, "09:00"),
        endAt: clinicLocalToIso(NEXT_TUESDAY, "09:30"),
        status: "CONFIRMED",
      });
      await loginAsDentist(page);
      await page.goto(`/dashboard/agenda?semana=${NEXT_MONDAY}`);
      const column = await boxOf(dayColumn(page, NEXT_TUESDAY), "coluna de terça");
      const before = await boxOf(blockOf(page, NEXT_TUESDAY, name), "bloco antes de cancelar");
      expectInsideColumn(before, column, "bloco antes de cancelar");

      // Quando abre o detalhe, escolhe "Cancelar agendamento" e confirma
      const { dialog, detail } = await openDetail(page, NEXT_TUESDAY, name, "09:00–09:30");
      await dialog.getByRole("button", { name: "Cancelar agendamento" }).click();
      const confirm = page.getByRole("dialog", { name: "Cancelar agendamento?" });
      await expect(confirm).toBeVisible();
      await confirm.getByRole("button", { name: "Sim, cancelar" }).click();

      // Então o detalhe mostra "Cancelado"
      await expect(detail.locator('[data-field="status"]')).toHaveText("Cancelado");

      // E, fechado o diálogo, o bloco não está mais na semana
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.locator("[data-appointment-id]").filter({ hasText: name })).toHaveCount(0);
      // Recarregada a página, continua fora (não é só estado local)
      await page.reload();
      await boxOf(dayColumn(page, NEXT_TUESDAY), "coluna de terça após recarregar");
      await expect(page.locator("[data-appointment-id]").filter({ hasText: name })).toHaveCount(0);
    } finally {
      deleteAppointmentsByContactName(name);
    }
  });
});

test.describe("[RN-38] editar contato e observação", () => {
  // CA-2.18: Dado um `CONFIRMED` futuro, quando ela corrige `contactName` e `notes`, então os
  // valores mudam, o `Patient` não muda, existe um `AppointmentEvent` `contact_updated` (sem os
  // valores) e nenhum e-mail é gerado.
  // (Camada P: os valores novos no detalhe, também depois de recarregar; Patient, evento e
  // e-mail são cobertos pela API.)
  test("[CA-2.18] corrigir nome e observação: o detalhe mostra os valores novos, também depois de recarregar", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = randomUUID().slice(0, 8);
    const name = `Contato ${tag}`;
    const fixedName = `Contato corrigido ${tag}`;
    const notes = `Prefere horário da tarde ${tag}`;
    try {
      // Dado um CONFIRMED futuro sem observação
      insertAppointment({
        contactName: name,
        startAt: clinicLocalToIso(NEXT_TUESDAY, "10:00"),
        endAt: clinicLocalToIso(NEXT_TUESDAY, "10:30"),
        status: "CONFIRMED",
      });
      await loginAsDentist(page);
      await page.goto(`/dashboard/agenda?semana=${NEXT_MONDAY}`);
      const { dialog, detail } = await openDetail(page, NEXT_TUESDAY, name, "10:00–10:30");
      await expect(detail.locator('[data-field="notes"]')).toHaveText("Sem observação");

      // Quando edita o contato: corrige o nome e escreve a observação, e salva
      await dialog.getByRole("button", { name: "Editar contato" }).click();
      const form = dialog.getByRole("form", { name: "Editar contato" });
      await expect(form.getByLabel("Nome", { exact: true })).toHaveValue(name);
      await form.getByLabel("Nome", { exact: true }).fill(fixedName);
      await form.getByLabel("Observação", { exact: true }).fill(notes);
      await form.getByRole("button", { name: "Salvar" }).click();

      // Então o detalhe mostra os valores novos
      await expect(detail.locator('[data-field="contactName"]')).toContainText(fixedName);
      await expect(detail.locator('[data-field="notes"]')).toHaveText(notes);

      // E, recarregada a página e reaberto o detalhe, os valores persistiram
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await page.reload();
      const reopened = await openDetail(page, NEXT_TUESDAY, fixedName, "10:00–10:30");
      await expect(reopened.detail.locator('[data-field="contactName"]')).toContainText(fixedName);
      await expect(reopened.detail.locator('[data-field="notes"]')).toHaveText(notes);
    } finally {
      deleteAppointmentsByContactName(fixedName);
      deleteAppointmentsByContactName(name);
    }
  });
});
