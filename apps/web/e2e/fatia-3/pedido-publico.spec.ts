import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page, type Request } from "@playwright/test";
import {
  addDays,
  clinicLocalToIso,
  formatClinicDate,
  todayInClinic,
  weekStartOf,
} from "../../src/lib/clinic-time";
import {
  deleteAppointmentsByContactName,
  deleteProceduresByName,
  insertProcedure,
} from "../support/db";
import { fakeTurnstile } from "../support/turnstile";

// Camada P. Tarefa 7 da fatia 3: pedido público em /agendar, em 375 px de largura.
// Relógio real: a data é sempre uma segunda daqui a 2 ou 3 semanas (dentro da janela de 31 dias).
// ATENÇÃO: o POST público aceita 2/min por IP; este arquivo faz exatamente 2 (sucesso e honeypot).
const API_URL = "http://localhost:3001";
const STARTS_60 = ["08:00", "08:30", "09:00", "09:30", "10:00", "13:30", "14:00", "14:30", "15:00", "15:30", "16:00"];
const STARTS_30 = ["08:00", "08:30", "09:00", "09:30", "10:00", "10:30", "13:30", "14:00", "14:30", "15:00", "15:30", "16:00", "16:30"];

test.use({ viewport: { width: 375, height: 740 } });

async function startsOn(request: APIRequestContext, date: string, serviceId?: string): Promise<string[]> {
  const query = `from=${date}&to=${date}${serviceId ? `&serviceId=${serviceId}` : ""}`;
  const res = await request.get(`${API_URL}/public/availability?${query}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { days: { starts: string[] }[] }).days[0].starts;
}

/** Segunda com a grade inteira livre (pula feriado). */
async function freeMonday(request: APIRequestContext): Promise<string> {
  const base = weekStartOf(todayInClinic());
  for (const offset of [14, 21]) {
    const monday = addDays(base, offset);
    if ((await startsOn(request, monday)).length === STARTS_30.length) return monday;
  }
  throw new Error("nenhuma segunda com a grade livre nas próximas semanas");
}

const days = (page: Page) => page.getByRole("group", { name: "Dias com horário" });
const times = (page: Page) => page.getByRole("group", { name: "Horários" });

async function pickDay(page: Page, date: string) {
  const day = days(page).getByRole("button", { name: formatClinicDate(date), exact: true });
  if ((await day.getAttribute("aria-pressed")) !== "true") await day.click();
  await expect(day).toHaveAttribute("aria-pressed", "true");
}

async function fill(page: Page, name: string, email: string) {
  const phone = `(31) 9${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
  await page.getByRole("textbox", { name: "Nome", exact: true }).fill(name);
  await page.getByRole("textbox", { name: "Telefone", exact: true }).fill(phone);
  await page.getByRole("textbox", { name: "E-mail", exact: true }).fill(email);
}

async function expectNoHorizontalScroll(page: Page, where: string) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width, `rolagem horizontal em ${where}`).toBeLessThanOrEqual(375);
}

function isBookingPost(r: Request): boolean {
  return r.method() === "POST" && new URL(r.url()).pathname === "/public/appointments";
}

test.describe("[RN-12] pedido pelo site", () => {
  // CA-3.1: Dado o site público, quando o paciente escolhe um procedimento de 60 min, então o
  // calendário mostra só os inícios da CA-1.1 (e equivalentes); trocando para "sem
  // procedimento", mostra a grade de 30 min.
  // CA-3.2: Dado nome, telefone, e-mail válidos e um horário livre, quando envia, então existe
  // um `PENDING` [...] e a tela de sucesso mostra o link `/cancelar#{token}` e diz que o
  // pedido aguarda aprovação.
  test("[CA-3.1][CA-3.2] em 375 px: 60 min e sem procedimento, envio e link de cancelamento", async ({ page, request }) => {
    test.setTimeout(90_000);
    const tag = randomUUID().slice(0, 8);
    const name = `Paciente ${tag}`;
    const email = `paciente-${tag}@example.com`;
    const procedureName = `E2E Online ${tag}`;
    const urls: string[] = [];
    page.on("request", (r) => urls.push(decodeURIComponent(r.url())));
    try {
      insertProcedure(procedureName, 60);
      const monday = await freeMonday(request);
      await fakeTurnstile(page);

      // "/" leva ao pedido
      await page.goto("/");
      await expect(page).toHaveURL(/\/agendar$/);
      await expect(page.getByRole("heading", { level: 1, name: "Agende sua consulta com a Dra. Eloísa Paiva" })).toBeVisible();
      const procedures = page.getByRole("radiogroup", { name: "Procedimento" });
      await expect(procedures.getByRole("radio", { name: "Sem procedimento" })).toBeChecked();

      // 60 min: só os inícios da CA-1.1
      await procedures.getByRole("radio", { name: `${procedureName} (60 min)` }).click();
      await pickDay(page, monday);
      await expect(times(page).getByRole("button")).toHaveText(STARTS_60);
      // Sem procedimento: grade de 30 min
      await procedures.getByRole("radio", { name: "Sem procedimento" }).click();
      await pickDay(page, monday);
      await expect(times(page).getByRole("button")).toHaveText(STARTS_30);
      await expectNoHorizontalScroll(page, "escolha do horário");

      await procedures.getByRole("radio", { name: `${procedureName} (60 min)` }).click();
      await pickDay(page, monday);
      await expect(times(page).getByRole("button")).toHaveText(STARTS_60);
      await times(page).getByRole("button", { name: "10:00", exact: true }).click();

      await expect(page.getByRole("group", { name: "Verificação anti-robô" })).toBeAttached();
      await expect(page.getByRole("link", { name: "Aviso de privacidade" })).toHaveAttribute("href", "/privacidade");
      const honeypot = page.locator('input[name="website"]');
      await expect(honeypot).toHaveAttribute("tabindex", "-1");
      await expect(honeypot).not.toBeInViewport();
      await fill(page, name, email);
      await expectNoHorizontalScroll(page, "formulário");

      const posted = page.waitForRequest(isBookingPost);
      await page.getByRole("button", { name: "Enviar pedido" }).click();
      const body = (await posted).postDataJSON() as Record<string, unknown>;
      expect(body).toMatchObject({ name, email, website: "", startAt: clinicLocalToIso(monday, "10:00") });

      await expect(page.getByRole("heading", { name: "Pedido enviado" })).toBeVisible();
      await expect(page.getByText("Seu pedido está aguardando aprovação.")).toBeVisible();
      await expect(page.getByRole("link", { name: "Link para cancelar o pedido" })).toHaveAttribute(
        "href",
        /\/cancelar#[A-Za-z0-9_-]{43}$/,
      );
      await expectNoHorizontalScroll(page, "sucesso");

      // O pedido ocupa o horário (RN-13): foi criado de verdade.
      expect(await startsOn(request, monday, body.serviceId as string)).not.toContain(
        clinicLocalToIso(monday, "10:00"),
      );
      for (const url of urls) {
        expect(url).not.toContain(name);
        expect(url).not.toContain(email);
      }
    } finally {
      deleteAppointmentsByContactName(name);
      deleteProceduresByName(procedureName);
    }
  });

  // CA-3.23: Dado o envio sem token de captcha válido, ou com o campo honeypot preenchido,
  // então o pedido é recusado (o honeypot com resposta de sucesso falsa, sem criar nada).
  test("[CA-3.23] honeypot preenchido: tela de sucesso e o horário continua livre", async ({ page, request }) => {
    const tag = randomUUID().slice(0, 8);
    const name = `Robo ${tag}`;
    try {
      const monday = await freeMonday(request);
      await fakeTurnstile(page);
      await page.goto("/agendar");
      await pickDay(page, monday);
      await times(page).getByRole("button", { name: "14:00", exact: true }).click();
      await fill(page, name, `robo-${tag}@example.com`);
      await page.locator('input[name="website"]').evaluate((el) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(el, "http://spam.example");
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });

      const posted = page.waitForRequest(isBookingPost);
      await page.getByRole("button", { name: "Enviar pedido" }).click();
      expect(((await posted).postDataJSON() as { website: string }).website).toBe("http://spam.example");

      await expect(page.getByRole("heading", { name: "Pedido enviado" })).toBeVisible();
      expect(await startsOn(request, monday)).toContain(clinicLocalToIso(monday, "14:00"));
    } finally {
      deleteAppointmentsByContactName(name);
    }
  });

  test("[CA-3.23] sem token de captcha (o script não entrega o widget): nada é enviado", async ({ page, request }) => {
    const monday = await freeMonday(request);
    await page.route("https://challenges.cloudflare.com/turnstile/**", (route) =>
      route.fulfill({ contentType: "application/javascript", body: "" }),
    );
    let posts = 0;
    page.on("request", (r) => {
      if (isBookingPost(r)) posts += 1;
    });
    await page.goto("/agendar");
    await pickDay(page, monday);
    await times(page).getByRole("button", { name: "09:00", exact: true }).click();
    await fill(page, "Sem Captcha", "sem-captcha@example.com");

    await page.getByRole("button", { name: "Enviar pedido" }).click();

    await expect(page.getByText("Aguarde a verificação anti-robô terminar e envie de novo.")).toBeVisible();
    expect(posts).toBe(0);
  });
});

test.describe("[RN-72] privacidade e cabeçalhos", () => {
  for (const path of ["/agendar", "/cancelar"]) {
    test(`[P] ${path} responde com Referrer-Policy: no-referrer`, async ({ request }) => {
      const res = await request.get(path);
      expect(res.headers()["referrer-policy"]).toBe("no-referrer");
    });
  }

  test("[P] /privacidade em 375 px: rascunho pendente de revisão, sem script de terceiros", async ({ page }) => {
    const external: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).hostname !== "localhost") external.push(r.url());
    });
    await page.goto("/privacidade");
    await expect(page.getByRole("heading", { level: 1, name: "Aviso de privacidade" })).toBeVisible();
    await expect(page.getByText(/pendente de revisão/i).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Retenção" })).toBeVisible();
    await expectNoHorizontalScroll(page, "privacidade");
    expect(external).toEqual([]);
  });
});
