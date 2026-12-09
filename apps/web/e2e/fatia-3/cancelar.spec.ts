import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  CANCELLATION_LABELS,
  CANCELLATION_STATE_MESSAGES,
  CANCELLATION_TEXTS,
} from "../../src/components/cancellation/cancellation-texts";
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
  insertLinkedAppointment,
  insertProcedure,
  readAppointmentByToken,
  setAppointmentCreatedAt,
  type LinkedAppointment,
} from "../support/db";

// Camada P. Tarefa 8 da fatia 3: /cancelar em 375 px, com relógio real e datas relativas.
// Os agendamentos entram direto no banco (o POST público aceita 2/min por IP na suíte inteira).
// ATENÇÃO: lookup e confirm aceitam 10/min por IP; este arquivo faz no máximo 9 lookups.
const API_URL = "http://localhost:3001";

test.use({ viewport: { width: 375, height: 740 } });

function linked(over: Partial<LinkedAppointment> & Pick<LinkedAppointment, "startAt" | "endAt">): LinkedAppointment {
  const tag = randomUUID().slice(0, 8);
  return {
    contactName: `Cancela ${tag}`,
    phone: `+55319${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
    contactEmail: `cancela-${tag}@example.com`,
    notes: `observacao-${tag}`,
    cancellationToken: randomBytes(32).toString("base64url"),
    status: "CONFIRMED",
    ...over,
  };
}

async function startsOn(request: APIRequestContext, date: string): Promise<string[]> {
  const res = await request.get(`${API_URL}/public/availability?from=${date}&to=${date}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { days: { starts: string[] }[] }).days[0].starts;
}

/** Segunda daqui a 2 ou 3 semanas com 10:00 livre (pula feriado). */
async function freeMonday(request: APIRequestContext): Promise<string> {
  const base = weekStartOf(todayInClinic());
  for (const offset of [14, 21]) {
    const monday = addDays(base, offset);
    if ((await startsOn(request, monday)).includes(clinicLocalToIso(monday, "10:00"))) return monday;
  }
  throw new Error("nenhuma segunda com 10:00 livre nas próximas semanas");
}

const cancelButton = (page: Page) => page.getByRole("button", { name: CANCELLATION_LABELS.cancel });

async function expectNoHorizontalScroll(page: Page, where: string) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width, `rolagem horizontal em ${where}`).toBeLessThanOrEqual(375);
}

/** Pedidos do navegador: nenhum fora do localhost e o token em nenhuma URL depois de aberta a página. */
function watchRequests(page: Page) {
  const external: string[] = [];
  const urls: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.hostname !== "localhost") external.push(r.url());
    // O Playwright não manda o fragmento ao servidor; qualquer ocorrência aqui é vazamento.
    urls.push(r.url().split("#")[0]);
  });
  return { external, urls };
}

test.describe("[RN-51] cancelar pelo link", () => {
  // CA-3.18: Dado o link de um `PENDING` (dentro do prazo) ou `CONFIRMED` futuro, quando o
  // paciente abre `/cancelar#{token}`, então vê data, hora, procedimento e um botão; nada muda
  // até clicar; clicando, `CANCELLED`, `cancelledBy = PATIENT`, e o horário volta a ficar livre.
  // CA-3.21: Dado a página de cancelamento, então ela não mostra telefone, e-mail nem
  // observação, e responde com `Referrer-Policy: no-referrer`.
  for (const status of ["CONFIRMED", "PENDING"] as const) {
    test(`[CA-3.18][CA-3.21] ${status}: abrir não muda nada; cancelar libera o horário`, async ({ page, request }) => {
      test.setTimeout(90_000);
      const procedureName = `E2E Cancelar procedimento ${randomUUID().slice(0, 8)}`;
      const monday = await freeMonday(request);
      const slot = clinicLocalToIso(monday, "10:00");
      const appt = linked({ status, startAt: slot, endAt: clinicLocalToIso(monday, "10:30"), procedureName });
      try {
        insertProcedure(procedureName, 30);
        insertLinkedAppointment(appt);
        expect(await startsOn(request, monday)).not.toContain(slot);
        const before = readAppointmentByToken(appt.cancellationToken);
        const seen = watchRequests(page);

        const response = await page.goto(`/cancelar#${appt.cancellationToken}`);
        expect(response?.headers()["referrer-policy"]).toBe("no-referrer");

        await expect(page.getByRole("heading", { level: 1, name: CANCELLATION_LABELS.pageHeading })).toBeVisible();
        await expect(cancelButton(page)).toBeVisible();
        await expect(page.getByText(formatClinicDate(monday)).first()).toBeVisible();
        await expect(page.getByText("10:00").first()).toBeVisible();
        await expect(page.getByText(procedureName).first()).toBeVisible();
        await expect(page.getByText(CANCELLATION_TEXTS.timeZone)).toBeVisible();
        const html = await page.content();
        for (const secret of [appt.phone.slice(-8), appt.contactEmail, appt.notes, appt.contactName]) {
          expect(html).not.toContain(secret);
        }
        await expectNoHorizontalScroll(page, "agendamento");
        // Abrir não grava nada.
        expect(readAppointmentByToken(appt.cancellationToken)).toEqual(before);

        await cancelButton(page).click();

        await expect(page.getByText(CANCELLATION_STATE_MESSAGES.cancelledByPatient)).toBeVisible();
        await expect(cancelButton(page)).toHaveCount(0);
        await expectNoHorizontalScroll(page, "cancelado");
        expect(readAppointmentByToken(appt.cancellationToken)).toMatchObject({
          status: "CANCELLED",
          cancelledBy: "PATIENT",
          cancelReason: "PATIENT",
          events: before.events + 1,
        });
        expect(await startsOn(request, monday)).toContain(slot);

        expect(seen.external).toEqual([]);
        for (const url of seen.urls) expect(url).not.toContain(appt.cancellationToken);
        const origins = await page.locator("script[src]").evaluateAll((els) =>
          els.map((el) => new URL((el as HTMLScriptElement).src).hostname),
        );
        expect(origins.filter((h) => h !== "localhost")).toEqual([]);
      } finally {
        deleteAppointmentsByContactName(appt.contactName);
        deleteProceduresByName(procedureName);
      }
    });
  }

  // CA-3.19: Dado o link de um agendamento que já começou [...], então a página mostra o estado
  // e não oferece cancelar.
  test("[CA-3.19] consulta que já começou: mostra o estado, sem botão", async ({ page }) => {
    const yesterday = addDays(todayInClinic(), -1);
    const appt = linked({
      startAt: clinicLocalToIso(yesterday, "05:00"),
      endAt: clinicLocalToIso(yesterday, "05:30"),
    });
    try {
      insertLinkedAppointment(appt);

      await page.goto(`/cancelar#${appt.cancellationToken}`);

      await expect(page.getByText(CANCELLATION_STATE_MESSAGES.alreadyStarted)).toBeVisible();
      await expect(page.getByText(CANCELLATION_STATE_MESSAGES.confirmed)).toBeVisible();
      await expect(cancelButton(page)).toHaveCount(0);
      await expectNoHorizontalScroll(page, "já começou");
    } finally {
      deleteAppointmentsByContactName(appt.contactName);
    }
  });
});

// Pedido para amanhã 00:00 (menos de 24h de distância a qualquer hora de hoje).
function pendingForTomorrow(createdAt: string): LinkedAppointment {
  const tomorrow = addDays(todayInClinic(), 1);
  return linked({
    status: "PENDING",
    startAt: clinicLocalToIso(tomorrow, "00:00"),
    endAt: clinicLocalToIso(tomorrow, "00:30"),
    createdAt,
  });
}
const twoDaysAgo = () => clinicLocalToIso(addDays(todayInClinic(), -2), "10:00");

test.describe("[RN-54] pendente com prazo vencido", () => {
  // CA-3.28: [...] quando o paciente abre o link (`lookup`), então a página diz que o pedido foi
  // cancelado por falta de aprovação, sem botão, e o banco não muda.
  test("[CA-3.28] abrir o link: mensagem de falta de aprovação, sem botão, banco igual", async ({ page }) => {
    const appt = pendingForTomorrow(twoDaysAgo());
    try {
      insertLinkedAppointment(appt);
      const before = readAppointmentByToken(appt.cancellationToken);

      await page.goto(`/cancelar#${appt.cancellationToken}`);

      await expect(page.getByText(CANCELLATION_STATE_MESSAGES.cancelledApprovalTimeout)).toBeVisible();
      await expect(cancelButton(page)).toHaveCount(0);
      await expectNoHorizontalScroll(page, "prazo vencido");
      expect(readAppointmentByToken(appt.cancellationToken)).toEqual(before);
      expect(before.status).toBe("PENDING");
    } finally {
      deleteAppointmentsByContactName(appt.contactName);
    }
  });

  // CA-3.28: [...] quando ele clica cancelar numa página aberta antes do prazo, então
  // `CANCELLED` com `cancelledBy = SYSTEM`, `cancelReason = APPROVAL_TIMEOUT`, e a página
  // mostra a mesma mensagem. O prazo "vence" envelhecendo o createdAt com a página aberta.
  test("[CA-3.28] clicar depois do prazo: SYSTEM + APPROVAL_TIMEOUT e a mesma mensagem", async ({ page }) => {
    // createdAt = agora: pedido em cima da hora, ainda aberto até amanhã 00:00.
    const appt = pendingForTomorrow(new Date().toISOString());
    try {
      insertLinkedAppointment(appt);
      await page.goto(`/cancelar#${appt.cancellationToken}`);
      await expect(cancelButton(page)).toBeVisible();

      setAppointmentCreatedAt(appt.cancellationToken, twoDaysAgo());
      await cancelButton(page).click();

      await expect(page.getByText(CANCELLATION_STATE_MESSAGES.cancelledApprovalTimeout)).toBeVisible();
      await expect(page.getByText(CANCELLATION_STATE_MESSAGES.cancelledByPatient)).toHaveCount(0);
      await expect(cancelButton(page)).toHaveCount(0);
      expect(readAppointmentByToken(appt.cancellationToken)).toMatchObject({
        status: "CANCELLED",
        cancelledBy: "SYSTEM",
        cancelReason: "APPROVAL_TIMEOUT",
      });
    } finally {
      deleteAppointmentsByContactName(appt.contactName);
    }
  });
});

test.describe("[RN-50] link inválido (Foco 5)", () => {
  for (const [label, path, requests] of [
    ["sem fragmento", "/cancelar", 0],
    ["fragmento vazio", "/cancelar#", 0],
    ["fragmento truncado", `/cancelar#${"A".repeat(20)}`, 1],
  ] as const) {
    test(`[CA-3.18] ${label}: "link inválido", sem erro no console e sem token vazio`, async ({ page }) => {
      const problems: string[] = [];
      page.on("pageerror", (e) => problems.push(e.message));
      page.on("console", (m) => {
        // O próprio Chrome registra o 404 esperado do lookup; não é erro da tela.
        const expected404 = requests > 0 && m.text().startsWith("Failed to load resource");
        if (m.type() === "error" && !expected404) problems.push(m.text());
      });
      const bodies: string[] = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && new URL(r.url()).pathname.startsWith("/public/cancellation/")) {
          bodies.push(r.postData() ?? "");
        }
      });

      await page.goto(path);

      await expect(page.getByText(CANCELLATION_TEXTS.invalidLink)).toBeVisible();
      await expect(cancelButton(page)).toHaveCount(0);
      await expectNoHorizontalScroll(page, label);
      await page.waitForLoadState("networkidle");
      expect(bodies).toHaveLength(requests);
      for (const body of bodies) expect((JSON.parse(body) as { token: string }).token).not.toBe("");
      expect(problems).toEqual([]);
    });
  }
});
