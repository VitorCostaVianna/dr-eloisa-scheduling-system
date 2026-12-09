import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { PENDING_LABELS, PENDING_TEXTS } from "../../src/components/pending/pending-texts";
import {
  addDays,
  clinicLocalToIso,
  formatClinicDate,
  formatClinicTime,
  formatTimeRange,
  localDateOf,
  todayInClinic,
  weekStartOf,
} from "../../src/lib/clinic-time";
import {
  deleteAppointmentsByContactName,
  deleteProceduresByName,
  insertAppointment,
  insertLinkedAppointment,
  insertProcedure,
  readAppointmentByToken,
  type LinkedAppointment,
} from "../support/db";
import { loginAsDentist } from "../support/login";
import { dayColumn } from "../support/week-grid";

// Camada P. Tarefa 9 da fatia 3: pedidos pendentes no painel.
// Os pedidos entram direto no banco (o POST público aceita 2/min por IP na suíte inteira).
// Relógio real: datas relativas; os prazos exatos usam folga de pelo menos 30 min.
const API_URL = "http://localhost:3001";
// Semana daqui a 3 semanas: futuro, dentro da janela pública de 31 dias.
const WEEK = addDays(weekStartOf(todayInClinic()), 21);
const TUESDAY = addDays(WEEK, 1);
const THURSDAY = addDays(WEEK, 3);
const FRIDAY = addDays(WEEK, 4);
const PENDING_STATUS = "Pendente de confirmação";

const HOUR = 3_600_000;
const QUARTER = 900_000;
/** Início em quarto de hora, `hours` (ou até 15 min a mais) depois de agora. */
function startingIn(hours: number): { startAt: string; endAt: string } {
  const start = Math.ceil((Date.now() + hours * HOUR) / QUARTER) * QUARTER;
  return {
    startAt: new Date(start).toISOString(),
    endAt: new Date(start + 2 * QUARTER).toISOString(),
  };
}

function slot(date: string, from: string, to: string) {
  return { startAt: clinicLocalToIso(date, from), endAt: clinicLocalToIso(date, to) };
}

function pending(
  prefix: string,
  over: Partial<LinkedAppointment> & Pick<LinkedAppointment, "startAt" | "endAt">,
): LinkedAppointment {
  const tag = randomUUID().slice(0, 8);
  return {
    contactName: `${prefix} ${tag}`,
    phone: `+55319${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
    contactEmail: `pedido-${tag}@example.com`,
    notes: `observacao-${tag}`,
    cancellationToken: randomBytes(32).toString("base64url"),
    status: "PENDING",
    ...over,
  };
}

function cleanup(...names: string[]) {
  for (const name of names) deleteAppointmentsByContactName(name);
}

const whenOf = (a: { startAt: string; endAt: string }) =>
  `${formatClinicDate(localDateOf(a.startAt))}, ${formatTimeRange(a.startAt, a.endAt)}`;

const list = (page: Page) => page.getByRole("list", { name: PENDING_LABELS.list });
const row = (page: Page, name: string) =>
  list(page).getByRole("listitem").filter({ hasText: name });
const nav = (page: Page) => page.getByRole("navigation", { name: "Painel" });
const detail = (page: Page) => page.getByRole("region", { name: "Detalhe do agendamento" });
const status = (page: Page) => detail(page).locator('[data-field="status"]');
const action = (page: Page, name: string) =>
  detail(page).getByRole("button", { name, exact: true });
const approveDialog = (page: Page) =>
  page.getByRole("dialog", { name: PENDING_LABELS.approveDialog });
const rejectDialog = (page: Page) =>
  page.getByRole("dialog", { name: PENDING_LABELS.rejectDialog });

async function openList(page: Page) {
  await page.goto("/dashboard/pedidos");
  await expect(
    page.getByRole("heading", { level: 1, name: PENDING_LABELS.pageHeading }),
  ).toBeVisible();
}

async function openRequest(page: Page, appt: LinkedAppointment) {
  await openList(page);
  await list(page)
    .getByRole("link", { name: PENDING_LABELS.openRequest(appt.contactName, whenOf(appt)) })
    .click();
  await expect(
    page.getByRole("heading", { level: 1, name: PENDING_LABELS.detailHeading }),
  ).toBeVisible();
  await expect(status(page)).toHaveText(PENDING_STATUS);
}

async function startsOn(request: APIRequestContext, date: string): Promise<string[]> {
  const res = await request.get(`${API_URL}/public/availability?from=${date}&to=${date}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { days: { starts: string[] }[] }).days[0].starts;
}

/** Quarta (sem feriado) das próximas semanas com `time` livre no site. */
async function freeWednesday(request: APIRequestContext, time: string): Promise<string> {
  const base = weekStartOf(todayInClinic());
  for (const offset of [16, 23, 9]) {
    const date = addDays(base, offset);
    if ((await startsOn(request, date)).includes(clinicLocalToIso(date, time))) return date;
  }
  throw new Error(`nenhuma quarta com ${time} livre`);
}

test.describe("[RN-23] pedidos em destaque no painel", () => {
  // CA-3.22: Dado o painel, então pedidos pendentes aparecem em destaque com contador no menu,
  // ordenados por início, cada um com o prazo ("cancela automaticamente em 5h" ou "pedido em
  // cima da hora — expira às 08:00").
  test("[CA-3.22] ordenados por início, com prazo; o contador muda a cada troca de rota", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // Criado agora a ~3h do início = em cima da hora. A 29h30 = cancela em 5h.
    const lastMinute = pending("Hora", startingIn(3));
    const auto = pending("Prazo", startingIn(29.5));
    const third = pending("Terceiro", slot(TUESDAY, "08:00", "08:30"));
    try {
      insertLinkedAppointment(auto);
      insertLinkedAppointment(lastMinute);
      await loginAsDentist(page);
      await openList(page);

      await expect(row(page, auto.contactName)).toContainText(PENDING_TEXTS.autoCancel("5h"));
      await expect(row(page, lastMinute.contactName)).toContainText(
        PENDING_TEXTS.expires(formatClinicTime(lastMinute.startAt)),
      );
      const texts = await list(page).getByRole("listitem").allTextContents();
      const position = (name: string) => texts.findIndex((t) => t.includes(name));
      expect(position(lastMinute.contactName)).toBeGreaterThanOrEqual(0);
      expect(position(lastMinute.contactName)).toBeLessThan(position(auto.contactName));

      const count = texts.length;
      await expect(
        nav(page).getByRole("link", { name: PENDING_LABELS.navItemWithCount(count), exact: true }),
      ).toBeVisible();

      // Navegação no cliente: a marca na janela prova que não houve recarga completa.
      await page.evaluate(() => {
        (window as unknown as { e2eMarker: number }).e2eMarker = 1;
      });
      await nav(page).getByRole("link", { name: "Procedimentos" }).click();
      await page.waitForURL(/\/dashboard\/procedimentos/);
      insertLinkedAppointment(third);
      await nav(page).getByRole("link", { name: "Agenda" }).click();
      await page.waitForURL(/\/dashboard\/agenda/);

      await expect(
        nav(page).getByRole("link", {
          name: PENDING_LABELS.navItemWithCount(count + 1),
          exact: true,
        }),
      ).toBeVisible();
      expect(
        await page.evaluate(() => (window as unknown as { e2eMarker?: number }).e2eMarker),
      ).toBe(1);
    } finally {
      cleanup(lastMinute.contactName, auto.contactName, third.contactName);
    }
  });
});

test.describe("[RN-20] aprovar pelo painel", () => {
  // CA-3.11: Dado um pedido sem procedimento, quando a dentista aprova escolhendo um
  // procedimento de 60 min e o horário seguinte está livre, então `CONFIRMED`, `serviceId`
  // preenchido, `endAt = startAt + 60`, `confirmedAt` preenchido. Se o horário seguinte
  // estiver ocupado, 409 e o pedido continua `PENDING`.
  test("[CA-3.11] horário seguinte ocupado mostra o conflito; livre, aprova com 60 min", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const procedureName = `E2E Aprovar ${randomUUID().slice(0, 8)}`;
    const appt = pending("Aprovar", slot(TUESDAY, "13:30", "14:00"));
    const next = `Seguinte ${randomUUID().slice(0, 8)}`;
    try {
      insertProcedure(procedureName, 60);
      insertLinkedAppointment(appt);
      insertAppointment({ contactName: next, ...slot(TUESDAY, "14:00", "14:30") });
      await loginAsDentist(page);
      await openRequest(page, appt);

      await action(page, PENDING_LABELS.approve).click();
      const dialog = approveDialog(page);
      await dialog.getByRole("combobox", { name: PENDING_LABELS.procedure }).click();
      await page.getByRole("option", { name: new RegExp(procedureName) }).click();
      await expect(dialog.getByLabel(PENDING_LABELS.duration)).toHaveValue("60");
      await dialog.getByRole("button", { name: PENDING_LABELS.confirmApprove }).click();

      await expect(dialog.getByText(`Conflita com ${next}, 14:00–14:30`)).toBeVisible();
      expect(readAppointmentByToken(appt.cancellationToken)).toMatchObject({
        status: "PENDING",
        serviceId: null,
      });

      // Liberado o horário seguinte, o mesmo envio é aceito.
      deleteAppointmentsByContactName(next);
      await dialog.getByRole("button", { name: PENDING_LABELS.back }).click();
      await action(page, PENDING_LABELS.approve).click();
      await dialog.getByRole("combobox", { name: PENDING_LABELS.procedure }).click();
      await page.getByRole("option", { name: new RegExp(procedureName) }).click();
      await dialog.getByRole("button", { name: PENDING_LABELS.confirmApprove }).click();

      await expect(status(page)).toHaveText("Confirmado");
      await expect(dialog).toHaveCount(0);
      const after = readAppointmentByToken(appt.cancellationToken);
      expect(after.status).toBe("CONFIRMED");
      expect(after.serviceId).not.toBeNull();
      expect(after.endAt).toBe(clinicLocalToIso(TUESDAY, "14:30"));

      await page.getByRole("link", { name: PENDING_LABELS.backToList }).click();
      await page.waitForURL(/\/dashboard\/pedidos$/);
      await expect(page.getByText(appt.contactName)).toHaveCount(0);
    } finally {
      cleanup(appt.contactName, next);
      deleteProceduresByName(procedureName);
    }
  });

  test("[CA-3.11] no detalhe da agenda: ações de pendente; aprovar vira bloco confirmado", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const appt = pending("Agenda", slot(FRIDAY, "09:00", "09:30"));
    try {
      insertLinkedAppointment(appt);
      await loginAsDentist(page);
      await page.goto(`/dashboard/agenda?semana=${WEEK}`);
      const block = dayColumn(page, FRIDAY)
        .locator("[data-appointment-id]")
        .filter({ hasText: appt.contactName });
      await block.getByRole("button", { name: "Abrir agendamento 09:00–09:30" }).click();
      await expect(status(page)).toHaveText(PENDING_STATUS);
      await expect(action(page, PENDING_LABELS.approve)).toBeVisible();
      await expect(action(page, PENDING_LABELS.reject)).toBeVisible();
      await expect(action(page, "Editar contato")).toBeVisible();
      await expect(action(page, "Remarcar")).toHaveCount(0);

      await action(page, PENDING_LABELS.approve).click();
      await approveDialog(page)
        .getByRole("button", { name: PENDING_LABELS.confirmApprove })
        .click();
      await expect(status(page)).toHaveText("Confirmado");

      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(block).toHaveAttribute("data-status", "CONFIRMED");
    } finally {
      cleanup(appt.contactName);
    }
  });
});

test.describe("[RN-21] recusar pelo painel", () => {
  // CA-3.12: Dado um `PENDING`, quando ela recusa sem texto, então `REJECTED`, `closedAt`
  // preenchido, e o horário aparece de novo na disponibilidade pública.
  // CA-3.27: Dado um `PENDING`, quando ela recusa com justificativa "Agenda cheia nesse dia" e
  // sugestão quarta 11/11 09:00, então `REJECTED` com `rejectionMessage` e `suggestedStartAt`
  // gravados; a disponibilidade de 11/11 09:00 continua livre para qualquer um.
  // (Datas relativas: o relógio é o real.)
  test("[CA-3.27][CA-3.12] com justificativa e sugestão: libera o pedido e não reserva a sugestão", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const wednesday = await freeWednesday(request, "10:00");
    const requested = clinicLocalToIso(wednesday, "10:00");
    const suggested = clinicLocalToIso(wednesday, "09:00");
    const appt = pending("Recusar", slot(wednesday, "10:00", "10:30"));
    try {
      expect(await startsOn(request, wednesday)).toContain(suggested);
      insertLinkedAppointment(appt);
      expect(await startsOn(request, wednesday)).not.toContain(requested);
      await loginAsDentist(page);
      await openRequest(page, appt);

      await action(page, PENDING_LABELS.reject).click();
      const dialog = rejectDialog(page);
      await expect(dialog).toContainText(PENDING_TEXTS.suggestionNotReserved);
      await dialog.getByLabel(PENDING_LABELS.rejectionMessage).fill("Agenda cheia nesse dia");
      await dialog.getByLabel(PENDING_LABELS.suggestedDate).fill(wednesday);
      await dialog.getByLabel(PENDING_LABELS.suggestedTime).fill("09:00");
      await dialog.getByRole("button", { name: PENDING_LABELS.confirmReject }).click();

      await expect(status(page)).toHaveText("Recusado");
      expect(readAppointmentByToken(appt.cancellationToken)).toMatchObject({
        status: "REJECTED",
        rejectionMessage: "Agenda cheia nesse dia",
        suggestedStartAt: suggested,
      });
      const starts = await startsOn(request, wednesday);
      expect(starts).toContain(requested);
      expect(starts).toContain(suggested);
    } finally {
      cleanup(appt.contactName);
    }
  });

  test("[CA-3.12] recusar em lote: só os selecionados viram recusados e o contador baixa", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const first = pending("Lote A", slot(THURSDAY, "13:30", "14:00"));
    const second = pending("Lote B", slot(THURSDAY, "14:00", "14:30"));
    const kept = pending("Lote C", slot(THURSDAY, "14:30", "15:00"));
    try {
      for (const appt of [first, second, kept]) insertLinkedAppointment(appt);
      await loginAsDentist(page);
      await openList(page);
      await expect(row(page, kept.contactName)).toBeVisible();
      const before = await list(page).getByRole("listitem").count();

      for (const appt of [first, second]) {
        await page
          .getByRole("checkbox", {
            name: PENDING_LABELS.selectRequest(appt.contactName, whenOf(appt)),
          })
          .click();
      }
      await page.getByRole("button", { name: PENDING_LABELS.rejectSelected }).click();
      const dialog = page.getByRole("dialog", { name: PENDING_LABELS.batchDialog(2) });
      await dialog.getByRole("button", { name: PENDING_LABELS.confirmBatch }).click();

      await expect(page.getByText(PENDING_TEXTS.batchRejected(2))).toBeVisible();
      await expect(row(page, first.contactName)).toHaveCount(0);
      await expect(row(page, second.contactName)).toHaveCount(0);
      await expect(row(page, kept.contactName)).toBeVisible();
      for (const appt of [first, second]) {
        expect(readAppointmentByToken(appt.cancellationToken)).toMatchObject({
          status: "REJECTED",
          rejectionMessage: null,
          suggestedStartAt: null,
        });
      }
      expect(readAppointmentByToken(kept.cancellationToken).status).toBe("PENDING");

      await nav(page).getByRole("link", { name: "Agenda" }).click();
      await page.waitForURL(/\/dashboard\/agenda/);
      await expect(
        nav(page).getByRole("link", {
          name: PENDING_LABELS.navItemWithCount(before - 2),
          exact: true,
        }),
      ).toBeVisible();
    } finally {
      cleanup(first.contactName, second.contactName, kept.contactName);
    }
  });
});

test.describe("[RN-15] cadastro divergente", () => {
  // CA-3.7: Dado um telefone que já é paciente "Maria Silva" com e-mail `a@x.com`, quando
  // alguém pede com esse telefone, nome "Mari" e e-mail `b@y.com`, então o `Patient` continua
  // "Maria Silva"/`a@x.com`, o agendamento guarda "Mari"/`b@y.com`, e o painel mostra o aviso
  // de divergência com opção de atualizar o cadastro.
  test("[CA-3.7] aviso na lista e no pedido; \"Atualizar cadastro\" copia o contato", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const tag = randomUUID().slice(0, 8);
    const appt = pending("Mari", {
      ...slot(TUESDAY, "09:00", "09:30"),
      contactEmail: `b-${tag}@y.com`,
      patientName: `Maria Silva ${tag}`,
      patientEmail: `a-${tag}@x.com`,
    });
    try {
      insertLinkedAppointment(appt);
      await loginAsDentist(page);
      await openList(page);
      await expect(row(page, appt.contactName)).toContainText("Dados diferentes do cadastro");
      await openRequest(page, appt);
      await expect(detail(page)).toContainText(
        PENDING_TEXTS.patientRecord(appt.patientName!, appt.patientEmail!),
      );
      expect(readAppointmentByToken(appt.cancellationToken).patient).toEqual({
        name: appt.patientName,
        email: appt.patientEmail,
      });

      await action(page, PENDING_LABELS.updatePatient).click();

      await expect(action(page, PENDING_LABELS.updatePatient)).toHaveCount(0);
      await expect(detail(page)).not.toContainText("Dados diferentes do cadastro");
      await expect(status(page)).toHaveText(PENDING_STATUS);
      expect(readAppointmentByToken(appt.cancellationToken).patient).toEqual({
        name: appt.contactName,
        email: appt.contactEmail,
      });
    } finally {
      cleanup(appt.contactName);
    }
  });
});

test.describe("[RN-38] editar contato de um pedido", () => {
  // CA-3.31: Dado um `PENDING`, quando a dentista edita `notes` e `contactEmail`, então
  // continua `PENDING`, com o mesmo prazo de 24h, e o token é rotacionado (RN-38).
  // (Camada P: status e prazo na tela; a rotação do token é coberta pela API.)
  test("[CA-3.31] editar observação e e-mail: continua pendente e com o mesmo prazo", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const appt = pending("Contato", startingIn(29.5));
    try {
      insertLinkedAppointment(appt);
      await loginAsDentist(page);
      await openRequest(page, appt);
      const deadline = page.getByText(PENDING_TEXTS.autoCancel("5h"));
      await expect(deadline).toBeVisible();

      await action(page, "Editar contato").click();
      const form = page.getByRole("form", { name: "Editar contato" });
      await form.getByLabel("E-mail").fill("novo-contato@example.com");
      await form.getByLabel("Observação").fill("ligar antes");
      await form.getByRole("button", { name: "Salvar" }).click();

      await expect(detail(page).locator('[data-field="notes"]')).toHaveText("ligar antes");
      await expect(status(page)).toHaveText(PENDING_STATUS);
      await page.reload();
      await expect(status(page)).toHaveText(PENDING_STATUS);
      await expect(deadline).toBeVisible();
    } finally {
      cleanup(appt.contactName);
    }
  });
});

test.describe("[RN-23] pedidos em 375 px", () => {
  test.use({ viewport: { width: 375, height: 740 } });

  async function expectNoHorizontalScroll(page: Page, where: string) {
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width, `rolagem horizontal em ${where}`).toBeLessThanOrEqual(375);
  }

  /** O diálogo inteiro cabe na largura da tela. */
  async function expectFits(page: Page, name: string) {
    const box = await page.getByRole("dialog", { name }).boundingBox();
    expect(box, `diálogo ${name}`).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  }

  test("[CA-3.22] lista, pedido e diálogos sem rolagem horizontal", async ({ page }) => {
    test.setTimeout(120_000);
    const long = "Maximiliana Albuquerque de Vasconcelos";
    const appt = pending(long, {
      ...slot(TUESDAY, "10:00", "10:30"),
      contactEmail: "maximiliana.albuquerque.de.vasconcelos@exemplo.com.br",
      patientName: "Maximiliana A. V.",
      patientEmail: "maximiliana.cadastro.antigo.de.vasconcelos@exemplo.com.br",
    });
    try {
      insertLinkedAppointment(appt);
      await loginAsDentist(page);
      await openList(page);
      await expect(row(page, appt.contactName)).toBeVisible();
      await expectNoHorizontalScroll(page, "lista");

      await openRequest(page, appt);
      await expect(action(page, PENDING_LABELS.updatePatient)).toBeVisible();
      await expectNoHorizontalScroll(page, "pedido");

      await action(page, PENDING_LABELS.approve).click();
      await expect(approveDialog(page)).toBeVisible();
      await expectFits(page, PENDING_LABELS.approveDialog);
      await expectNoHorizontalScroll(page, "aprovar");
      await approveDialog(page).getByRole("button", { name: PENDING_LABELS.back }).click();

      await action(page, PENDING_LABELS.reject).click();
      await expect(rejectDialog(page)).toBeVisible();
      await expectFits(page, PENDING_LABELS.rejectDialog);
      await expectNoHorizontalScroll(page, "recusar");
    } finally {
      cleanup(appt.contactName);
    }
  });
});
