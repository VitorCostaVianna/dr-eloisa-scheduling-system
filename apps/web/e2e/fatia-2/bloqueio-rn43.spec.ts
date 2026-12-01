import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { addDays, clinicLocalToIso, todayInClinic, weekStartOf } from "../../src/lib/clinic-time";
import {
  deleteAppointmentsByContactName,
  deleteBlocksByReason,
  insertAppointment,
} from "../support/db";
import { loginAsDentist } from "../support/login";
import { boxOf, dayColumn, expectInsideColumn } from "../support/week-grid";

// Camada P. Tarefa 12 da fatia 2 (prévia de bloqueio com "manter", RN-43).
// Relógio real (a API recusa início no passado): a semana é sempre a PRÓXIMA a partir de hoje.
// Dados com nome único por teste, apagados no `finally`. Sessão reaproveitada (loginAsDentist)
// por causa do throttle de login (5/min).
const NEXT_MONDAY = addDays(weekStartOf(todayInClinic()), 7);
const NEXT_TUESDAY = addDays(NEXT_MONDAY, 1);

/** Bloco do agendamento `name` na coluna do dia. */
const blockOf = (page: Page, date: string, name: string) =>
  dayColumn(page, date).locator("[data-appointment-id]").filter({ hasText: name });

async function openBlockPreview(page: Page, reason: string) {
  await page.goto("/dashboard/bloqueios");
  await page.getByRole("radio", { name: "Período" }).check();
  await page.getByLabel("Data", { exact: true }).fill(NEXT_TUESDAY);
  await page.getByLabel("Início", { exact: true }).fill("13:30");
  await page.getByLabel("Fim", { exact: true }).fill("16:30");
  await page.getByLabel("Motivo", { exact: true }).fill(reason);
  await page.getByRole("button", { name: "Criar bloqueio" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Este bloqueio atinge 3 agendamento(s)")).toBeVisible();
  return dialog;
}

test.describe("[RN-43] prévia do bloqueio com 'manter'", () => {
  // CA-2.11: Dado um bloqueio de 13:30 a 16:30 na terça que atinge A (14:00), B (15:00) e C
  // (16:00), todos `CONFIRMED`, quando a prévia é mostrada, então os três aparecem com um
  // checkbox "Manter" desmarcado; se ela marcar B e confirmar, A e C são cancelados e B
  // continua; se ela fechar a prévia sem confirmar, nada muda.
  test("[CA-2.11] prévia de 13:30–16:30 com A, B, C: fechar não muda nada; marcar B e confirmar deixa só B na terça à tarde", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const suffix = randomUUID().slice(0, 8);
    const reason = `Bloqueio RN43 ${suffix}`;
    const names = {
      A: `Afetado A ${suffix}`,
      B: `Afetado B ${suffix}`,
      C: `Afetado C ${suffix}`,
    };
    try {
      // Dado A (14:00), B (15:00) e C (16:00), CONFIRMED, na terça da próxima semana
      for (const [name, from, to] of [
        [names.A, "14:00", "14:30"],
        [names.B, "15:00", "15:30"],
        [names.C, "16:00", "16:30"],
      ] as const) {
        insertAppointment({
          contactName: name,
          startAt: clinicLocalToIso(NEXT_TUESDAY, from),
          endAt: clinicLocalToIso(NEXT_TUESDAY, to),
          status: "CONFIRMED",
        });
      }
      await loginAsDentist(page);

      // Quando abre a prévia do bloqueio de 13:30 a 16:30
      const dialog = await openBlockPreview(page, reason);

      // Então os três aparecem, cada um com "Manter" desmarcado
      const items = dialog.locator("li[data-appointment-id]");
      await expect(items).toHaveCount(3);
      for (const name of Object.values(names)) {
        const row = items.filter({ hasText: name });
        await expect(row).toHaveCount(1);
        await expect(row.getByRole("checkbox", { name: "Manter" })).not.toBeChecked();
      }

      // Quando fecha a prévia sem confirmar, pelo "Fechar" do rodapé. O X do canto também se
      // chama "Fechar" e vem depois no DOM: localizar pela posição pegaria o X (revisão I-2).
      await dialog
        .locator('[data-slot="dialog-footer"]')
        .getByRole("button", { name: "Fechar" })
        .click();
      await expect(page.getByRole("dialog")).toHaveCount(0);

      // Então nenhum bloqueio foi criado: a lista é RECARREGADA do servidor antes de afirmar
      // (sem recarregar, a lista antiga passaria de qualquer jeito; revisão M-8)...
      await page.goto("/dashboard/bloqueios");
      await expect(page.getByRole("button", { name: "Criar bloqueio" })).toBeVisible();
      await expect(page.getByText(reason)).toHaveCount(0);
      // ...e os três continuam na agenda. A camada P prova só a visibilidade; o status
      // (`CANCELLED`/`CONFIRMED`, `cancelReason = BLOCK`) e a disponibilidade pública da tarde
      // vazia são provados na API (Tarefa 8).
      await page.goto(`/dashboard/agenda?semana=${NEXT_MONDAY}`);
      const column = await boxOf(dayColumn(page, NEXT_TUESDAY), "coluna de terça");
      for (const name of Object.values(names)) {
        expectInsideColumn(
          await boxOf(blockOf(page, NEXT_TUESDAY, name), `bloco de ${name}`),
          column,
          name,
        );
      }

      // Quando abre a prévia de novo, marca B e confirma
      const dialog2 = await openBlockPreview(page, reason);
      const rowB = dialog2.locator("li[data-appointment-id]").filter({ hasText: names.B });
      await rowB.getByRole("checkbox", { name: "Manter" }).click();
      await expect(rowB.getByRole("checkbox", { name: "Manter" })).toBeChecked();
      await dialog2.getByRole("button", { name: "Confirmar" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(
        page.getByRole("list", { name: "Bloqueios" }).getByText(reason),
      ).toBeVisible();

      // Então na agenda só B aparece na terça à tarde
      await page.goto(`/dashboard/agenda?semana=${NEXT_MONDAY}`);
      const column2 = await boxOf(dayColumn(page, NEXT_TUESDAY), "coluna de terça");
      expectInsideColumn(
        await boxOf(blockOf(page, NEXT_TUESDAY, names.B), "bloco de B"),
        column2,
        "B",
      );
      const boxB = await blockOf(page, NEXT_TUESDAY, names.B).boundingBox();
      expect(boxB, "B: boundingBox").not.toBeNull();
      await expect(blockOf(page, NEXT_TUESDAY, names.A)).toHaveCount(0);
      await expect(blockOf(page, NEXT_TUESDAY, names.C)).toHaveCount(0);
    } finally {
      deleteBlocksByReason(reason);
      for (const name of Object.values(names)) deleteAppointmentsByContactName(name);
    }
  });
});
