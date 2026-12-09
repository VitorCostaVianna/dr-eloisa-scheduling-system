import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { OPS_TEXTS } from "../../src/components/dashboard/ops-texts";
import { PENDING_LABELS } from "../../src/components/pending/pending-texts";
import { addDays, clinicLocalToIso, todayInClinic, weekStartOf } from "../../src/lib/clinic-time";
import {
  appointmentIdByToken,
  deleteAppointmentsByContactName,
  deleteFailedNotifications,
  insertFailedNotification,
  insertLinkedAppointment,
  loadApiTestEnv,
} from "../support/db";
import { loginAsDentist } from "../support/login";

// Camada P. Tarefa 4 da fatia 4. O link do e-mail é `/dashboard/pedidos/<id>`.
// Cada teste de login faz um POST /auth/login (limite de 5/min por IP).
const WEB = "http://localhost:3000";

/** Preenche o formulário já aberto (sem `goto`: o `next` da URL precisa sobreviver). */
async function submitLogin(page: Page) {
  const env = loadApiTestEnv();
  await page.getByLabel("Email").fill(env.SEED_DENTIST_EMAIL);
  await page.getByLabel("Senha").fill(env.SEED_DENTIST_PASSWORD);
  await page.getByRole("button", { name: "Entrar" }).click();
}

test.describe("[CA-4.1] link do pedido", () => {
  test("[CA-4.1] sem sessão: leva ao login e depois ao pedido", async ({ page }) => {
    const date = addDays(weekStartOf(todayInClinic()), 22);
    const tag = randomUUID().slice(0, 8);
    const contactName = `Link Email ${tag}`;
    const token = randomBytes(32).toString("base64url");
    insertLinkedAppointment({
      contactName,
      phone: `+55319${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
      contactEmail: `link-${tag}@example.com`,
      notes: "",
      cancellationToken: token,
      startAt: clinicLocalToIso(date, "16:00"),
      endAt: clinicLocalToIso(date, "16:30"),
      status: "PENDING",
    });
    try {
      const path = `/dashboard/pedidos/${appointmentIdByToken(token)}`;

      await page.goto(path);
      await expect(page.getByRole("button", { name: "Entrar" })).toBeVisible();
      const login = new URL(page.url());
      expect(login.pathname).toBe("/login");
      expect(login.searchParams.get("next")).toBe(path);

      await submitLogin(page);

      await expect(page).toHaveURL(`${WEB}${path}`);
      await expect(page.getByRole("heading", { name: PENDING_LABELS.detailHeading })).toBeVisible();
      await expect(page.getByRole("region", { name: "Detalhe do agendamento" })).toContainText(
        contactName,
      );
    } finally {
      deleteAppointmentsByContactName(contactName);
    }
  });

  for (const next of ["https://evil.example/roubo", "/.//evil.example/roubo"]) {
    test(`[CA-4.1] next=${next} não sai do site`, async ({ page }) => {
      const outside: string[] = [];
      await page.route(/^https?:\/\/evil\.example\//, async (route) => {
        outside.push(route.request().url());
        await route.fulfill({ status: 200, body: "fora" });
      });
      await page.goto(`/login?next=${encodeURIComponent(next)}`);

      await submitLogin(page);

      await page.waitForURL((url) => url.pathname !== "/login");
      expect(new URL(page.url()).origin).toBe(WEB);
      expect(outside).toEqual([]);
      if (next.startsWith("https:")) await expect(page).toHaveURL(/\/dashboard(\/agenda)?/);
    });
  }
});

test.describe("aviso de e-mail com falha", () => {
  test.afterEach(() => deleteFailedNotifications());

  /**
   * Entra e descarrega a página: o login já carrega o painel, e a leitura dessa carga não pode
   * entrar na conta (nem responder pela carga que o teste vai fazer).
   */
  async function loginAndLeave(page: Page) {
    await loginAsDentist(page);
    await page.goto("about:blank");
  }

  function countReads(page: Page): { total: () => number } {
    let total = 0;
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === "/ops/status") total++;
    });
    return { total: () => total };
  }

  test("com falha: aparece, com uma só leitura por carga", async ({ page }) => {
    deleteFailedNotifications();
    insertFailedNotification(`e2e-${randomUUID()}`);
    insertFailedNotification(`e2e-${randomUUID()}`);
    await loginAndLeave(page);
    const reads = countReads(page);

    await page.goto("/dashboard/agenda");
    const notice = page.getByText(OPS_TEXTS.failedNotifications(2));
    await expect(notice).toBeVisible();

    // Troca de rota pelo menu não é carga nova: não relê.
    await page
      .getByRole("navigation", { name: "Painel" })
      .getByRole("link", { name: /^Pedidos/ })
      .click();
    await expect(page).toHaveURL(/\/dashboard\/pedidos/);
    await page.waitForLoadState("networkidle");
    await expect(notice).toBeVisible();
    expect(reads.total()).toBe(1);
  });

  test("sem falha: não aparece", async ({ page }) => {
    deleteFailedNotifications();
    await loginAndLeave(page);
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/ops/status");

    await page.goto("/dashboard/agenda");
    expect((await answered).status()).toBe(200);
    await page.waitForLoadState("networkidle");

    await expect(page.getByText(/não p(ôde|uderam) ser enviado/)).toHaveCount(0);
  });
});
