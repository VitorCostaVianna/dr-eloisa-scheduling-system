import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { clinicLocalToIso, formatClinicDate } from "../../src/lib/clinic-time";
import {
  deleteAppointmentsByContactName,
  deleteBlocksByReason,
  deleteHolidayOverride,
  insertAppointment,
  insertBlock,
  insertHolidayOverride,
} from "../support/db";
import { loginAsDentist } from "../support/login";

// Camada P. Tarefa 9 da fatia 2. Semana fixa de 16/11/2037 (sex 20/11 = Consciência Negra),
// tudo inserido direto no banco de teste e apagado no fim. A semana é futura de propósito: os
// PENDING precisam estar dentro do prazo (início no futuro, createdAt = agora, bem antes de
// startAt − 24h; RN-23/RN-25), senão a expiração da fatia 3 os tiraria da agenda. 2037 é o
// primeiro ano depois de 2026 em que 20/11 volta a cair numa sexta.
//
// Contratos assumidos para a WeekView (ver relatório da Tarefa 9):
// - coluna do dia: `role="list"` nomeada pelo cabeçalho (id = data) — já existe desde a fatia 1;
// - agendamento: elemento com `data-status="<STATUS>"` contendo nome, "HH:mm–HH:mm" e procedimento;
//   o PENDING tem o rótulo visível "Pendente";
// - bloqueio: `role="listitem"` da coluna com o motivo no texto — já existe;
// - faixa de atendimento: elemento com `data-kind="working-hours"` dentro da coluna do dia,
//   um por faixa, ocupando a altura [início, fim) da faixa;
// - cabeçalho do dia (pai do elemento `id=<data>`): nome do feriado + "fechado"; desbloqueado,
//   o texto "desbloqueado";
// - rótulos de hora da régua: texto exato "HH:00" fora de qualquer `[data-status]`.
const MONDAY = "2037-11-16";
const TUESDAY = "2037-11-17";
const WEDNESDAY = "2037-11-18";
const FRIDAY = "2037-11-20";
const PX = 2; // tolerância de alinhamento (brief: 2 px)

type Box = { x: number; y: number; width: number; height: number };

const dayColumn = (page: Page, date: string) =>
  page.getByRole("list", { name: formatClinicDate(date), exact: true });

const dayHeader = (page: Page, date: string) =>
  page.locator(`[id="${date}"]`).locator("..");

async function boxOf(locator: Locator, what: string): Promise<Box> {
  await expect(locator, `${what}: visível`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${what}: boundingBox`).not.toBeNull();
  return box!;
}

/** Topo do rótulo "HH:00" da régua de horas (fora dos agendamentos). */
async function hourLineY(page: Page, hour: number): Promise<number> {
  const text = `${String(hour).padStart(2, "0")}:00`;
  const candidates = page
    .getByRole("region", { name: "Agenda semanal" })
    .getByText(text, { exact: true });
  await expect(candidates.first(), `rótulo ${text} da régua`).toBeVisible();
  // O horário de um agendamento também pode ser "HH:00": só vale o que está fora de [data-status].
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
async function lineY(page: Page, hhmm: string): Promise<number> {
  const [h, m] = hhmm.split(":").map(Number);
  const y0 = await hourLineY(page, h);
  if (m === 0) return y0;
  const y1 = await hourLineY(page, h + 1);
  return y0 + ((y1 - y0) * m) / 60;
}

function expectInsideColumn(box: Box, column: Box, what: string) {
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

async function expectSpan(
  page: Page,
  box: Box,
  from: string,
  to: string,
  what: string,
) {
  const top = await lineY(page, from);
  const bottom = await lineY(page, to);
  expect(
    Math.abs(box.y - top),
    `${what}: topo ${box.y} vs linha ${from} ${top}`,
  ).toBeLessThanOrEqual(PX);
  expect(
    Math.abs(box.y + box.height - bottom),
    `${what}: base ${box.y + box.height} vs linha ${to} ${bottom}`,
  ).toBeLessThanOrEqual(PX);
}

/**
 * O texto do elemento cabe inteiro: nem reticências (scrollWidth > clientWidth) nem corte pela
 * borda do bloco (o `overflow-hidden` do bloco esconde o que passar da caixa dele).
 */
async function expectWhole(locator: Locator, container: Box, what: string) {
  const box = await boxOf(locator, what);
  expectInsideColumn(box, container, `${what} (dentro do bloco)`);
  const { scrollWidth, clientWidth } = await locator.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(clientWidth, `${what}: clientWidth > 0`).toBeGreaterThan(0);
  expect(
    scrollWidth,
    `${what}: sem truncar (scrollWidth ${scrollWidth} vs clientWidth ${clientWidth})`,
  ).toBeLessThanOrEqual(clientWidth);
}

test.describe("[RN-13] [RN-30] [RN-46] visão semanal", () => {
  // CA-2.15: Dado a visão semanal, então ela mostra os agendamentos com nome, horário,
  // procedimento e status (pendente visualmente distinto), bloqueios, feriados,
  // desbloqueios e as faixas de atendimento, tudo no fuso da clínica.
  test("[CA-2.15] semana de 16/11/2037: agendamentos, pendente distinto, bloqueio, feriado, desbloqueio e faixas na coluna certa", async ({
    page,
  }) => {
    // ~8 chamadas de banco por subprocesso + duas cargas da agenda: o padrão de 30 s é curto.
    test.setTimeout(90_000);
    const tag = randomUUID().slice(0, 8);
    const maria = `Maria ${tag}`;
    const pendingName = `Paciente ${tag}`;
    const procedureName = `E2E Limpeza ${tag}`;
    const reason = `Bloqueio ${tag}`;
    try {
      // Dado um CONFIRMED seg 16/11 10:00 "Maria" com procedimento, um PENDING ter 17/11
      // 09:00 e um bloqueio qua 18/11 13:30–15:00 (20/11 é feriado, sem desbloqueio)
      deleteHolidayOverride(FRIDAY);
      insertAppointment({
        contactName: maria,
        startAt: clinicLocalToIso(MONDAY, "10:00"),
        endAt: clinicLocalToIso(MONDAY, "10:30"),
        procedureName,
        status: "CONFIRMED",
      });
      insertAppointment({
        contactName: pendingName,
        startAt: clinicLocalToIso(TUESDAY, "09:00"),
        endAt: clinicLocalToIso(TUESDAY, "09:30"),
        status: "PENDING",
      });
      insertBlock({
        startAt: clinicLocalToIso(WEDNESDAY, "13:30"),
        endAt: clinicLocalToIso(WEDNESDAY, "15:00"),
        reason,
      });
      await loginAsDentist(page);

      // Quando abre a agenda da semana
      await page.goto(`/dashboard/agenda?semana=${MONDAY}`);

      // Então o CONFIRMED está na coluna de segunda, com nome, 10:00–10:30 e procedimento,
      // e o topo alinhado à linha de 10:00
      const mondayCol = await boxOf(dayColumn(page, MONDAY), "coluna de segunda");
      const confirmed = dayColumn(page, MONDAY)
        .locator('[data-status="CONFIRMED"]')
        .filter({ hasText: maria });
      const confirmedBox = await boxOf(confirmed, "CONFIRMED de segunda");
      expectInsideColumn(confirmedBox, mondayCol, "CONFIRMED");
      await expect(confirmed).toContainText(/10:00\s?–\s?10:30/);
      await expect(confirmed.getByText(procedureName)).toBeVisible();
      await expect(confirmed.getByText("Pendente", { exact: true })).toHaveCount(0);
      const tenOClock = await lineY(page, "10:00");
      expect(
        Math.abs(confirmedBox.y - tenOClock),
        `topo do bloco de 10:00 (${confirmedBox.y}) vs linha de 10:00 (${tenOClock})`,
      ).toBeLessThanOrEqual(PX);

      // E o PENDING está na coluna de terça, 09:00–09:30, com o rótulo visível "Pendente"
      const tuesdayCol = await boxOf(dayColumn(page, TUESDAY), "coluna de terça");
      const pending = dayColumn(page, TUESDAY)
        .locator('[data-status="PENDING"]')
        .filter({ hasText: pendingName });
      const pendingBox = await boxOf(pending, "PENDING de terça");
      expectInsideColumn(pendingBox, tuesdayCol, "PENDING");
      await expect(pending).toContainText(/09:00\s?–\s?09:30/);
      await expectSpan(page, pendingBox, "09:00", "09:30", "PENDING");
      const pendingLabel = pending.getByText("Pendente", { exact: true });
      expectInsideColumn(
        await boxOf(pendingLabel, 'rótulo "Pendente"'),
        pendingBox,
        'rótulo "Pendente" (dentro do bloco)',
      );

      // E o bloqueio está na coluna de quarta, de 13:30 a 15:00
      const wednesdayCol = await boxOf(dayColumn(page, WEDNESDAY), "coluna de quarta");
      const block = dayColumn(page, WEDNESDAY)
        .getByRole("listitem")
        .filter({ hasText: reason });
      const blockBox = await boxOf(block, "bloqueio de quarta");
      expectInsideColumn(blockBox, wednesdayCol, "bloqueio");
      await expectSpan(page, blockBox, "13:30", "15:00", "bloqueio");

      // E as faixas de segunda (08:00–11:00, 13:30–17:00) estão visíveis na coluna
      const mondayBands = dayColumn(page, MONDAY).locator('[data-kind="working-hours"]');
      await expect(mondayBands, "faixas de segunda").toHaveCount(2);
      const bandBoxes = [
        await boxOf(mondayBands.nth(0), "faixa 1 de segunda"),
        await boxOf(mondayBands.nth(1), "faixa 2 de segunda"),
      ].sort((a, b) => a.y - b.y);
      expectInsideColumn(bandBoxes[0], mondayCol, "faixa 08:00–11:00");
      expectInsideColumn(bandBoxes[1], mondayCol, "faixa 13:30–17:00");
      await expectSpan(page, bandBoxes[0], "08:00", "11:00", "faixa 08:00–11:00");
      await expectSpan(page, bandBoxes[1], "13:30", "17:00", "faixa 13:30–17:00");

      // E 20/11 está marcado como feriado (fechado), no cabeçalho da sexta
      const fridayCol = await boxOf(dayColumn(page, FRIDAY), "coluna de sexta");
      const fridayHeader = dayHeader(page, FRIDAY);
      await expect(fridayHeader).toContainText("Consciência Negra");
      await expect(fridayHeader).toContainText("fechado");
      await expect(fridayHeader).not.toContainText(/desbloqueado/i);
      const headerBox = await boxOf(fridayHeader, "cabeçalho de sexta");
      expect(
        headerBox.x >= fridayCol.x - PX &&
          headerBox.x + headerBox.width <= fridayCol.x + fridayCol.width + PX,
        `cabeçalho de 20/11 na faixa horizontal da coluna de sexta (${JSON.stringify(headerBox)} / ${JSON.stringify(fridayCol)})`,
      ).toBe(true);

      // Quando 20/11 é desbloqueado e a página recarregada
      insertHolidayOverride(FRIDAY);
      await page.reload();

      // Então 20/11 aparece "desbloqueado" e com a faixa de sexta (08:00–10:30)
      const fridayHeaderAfter = dayHeader(page, FRIDAY);
      await expect(fridayHeaderAfter).toContainText("Consciência Negra");
      await expect(fridayHeaderAfter).toContainText(/desbloqueado/i);
      await expect(fridayHeaderAfter).not.toContainText("fechado");
      const fridayColAfter = await boxOf(dayColumn(page, FRIDAY), "coluna de sexta");
      const fridayBands = dayColumn(page, FRIDAY).locator('[data-kind="working-hours"]');
      await expect(fridayBands, "faixas de sexta").toHaveCount(1);
      const fridayBand = await boxOf(fridayBands, "faixa de sexta");
      expectInsideColumn(fridayBand, fridayColAfter, "faixa de sexta");
      await expectSpan(page, fridayBand, "08:00", "10:30", "faixa de sexta");
    } finally {
      deleteAppointmentsByContactName(maria);
      deleteAppointmentsByContactName(pendingName);
      deleteBlocksByReason(reason);
      deleteHolidayOverride(FRIDAY);
    }
  });
});

test.describe("[RN-45] selo \"fora do horário\" na visão semanal", () => {
  // Achado I1 da revisão da Tarefa 9: o intervalo "HH:mm–HH:mm" e o rótulo "Pendente" não
  // podem engolir o selo "fora do horário" (RN-45: "o painel os destaca como 'fora do
  // horário'"). Viewport estreito (1024 px), onde a coluna do dia fica perto do mínimo.
  test("[P] PENDING de 30 min fora do horário a 1024 px: intervalo e selo inteiros dentro do bloco", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const tag = randomUUID().slice(0, 8);
    const contactName = `Paciente ${tag}`;
    try {
      // Dado um PENDING qua 18/11 18:00–18:30 (quarta vai até 17:00) com procedimento
      insertAppointment({
        contactName,
        startAt: clinicLocalToIso(WEDNESDAY, "18:00"),
        endAt: clinicLocalToIso(WEDNESDAY, "18:30"),
        procedureName: `E2E Canal ${tag}`,
        status: "PENDING",
      });
      await page.setViewportSize({ width: 1024, height: 768 });
      await loginAsDentist(page);

      // Quando abre a agenda da semana
      await page.goto(`/dashboard/agenda?semana=${MONDAY}`);

      // Então o bloco está na coluna de quarta, e o intervalo e o selo aparecem inteiros
      const wednesdayCol = await boxOf(dayColumn(page, WEDNESDAY), "coluna de quarta");
      const appt = dayColumn(page, WEDNESDAY)
        .locator('[data-status="PENDING"]')
        .filter({ hasText: contactName });
      const apptBox = await boxOf(appt, "PENDING de quarta 18:00");
      expectInsideColumn(apptBox, wednesdayCol, "PENDING de quarta");
      await expectWhole(
        appt.getByText("18:00–18:30", { exact: true }),
        apptBox,
        'intervalo "18:00–18:30"',
      );
      await expectWhole(
        appt.getByText("fora do horário", { exact: true }),
        apptBox,
        'selo "fora do horário"',
      );
    } finally {
      deleteAppointmentsByContactName(contactName);
    }
  });
});

test.describe("[RN-34] grade semanal que estica", () => {
  // CA-2.23: Dado uma semana sem agendamento fora de 07:00–19:00, então a grade semanal vai
  // das 07:00 às 19:00. Dado nela um encaixe (RN-34) 06:30–07:00 ou 19:00–19:45, então a grade
  // daquela semana estica, em horas cheias, até conter o agendamento inteiro (06:00 e 20:00,
  // nos exemplos) e ele aparece na posição do seu horário.
  // Semana própria (23/11/2026, sem feriado), para o resto da suíte não esticar esta grade.
  test("[CA-2.23] semana de 23/11: 07:00–19:00; com encaixes 06:30 e 19:00–19:45 estica para 06:00–20:00", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const WEEK = "2026-11-23";
    const TUE = "2026-11-24";
    const WED = "2026-11-25";
    const tag = randomUUID().slice(0, 8);
    const early = `Cedo ${tag}`;
    const late = `Tarde ${tag}`;
    const ruler = (text: string) =>
      page.getByRole("region", { name: "Agenda semanal" }).getByText(text, { exact: true });
    const hourHeight = async () => (await hourLineY(page, 18)) - (await hourLineY(page, 17));
    try {
      // Dado a semana sem agendamento fora de 07:00–19:00
      await loginAsDentist(page);
      await page.goto(`/dashboard/agenda?semana=${WEEK}`);

      // Então a grade vai das 07:00 às 19:00
      const before = await boxOf(dayColumn(page, TUE), "coluna de terça");
      await expect(ruler("06:00")).toHaveCount(0);
      await expect(ruler("19:00")).toHaveCount(0);
      expect(
        Math.abs(before.y - (await hourLineY(page, 7))),
        "topo da grade na linha de 07:00",
      ).toBeLessThanOrEqual(PX);
      expect(
        Math.abs(before.y + before.height - ((await hourLineY(page, 18)) + (await hourHeight()))),
        "base da grade em 19:00",
      ).toBeLessThanOrEqual(PX);

      // Dado nela um encaixe 06:30–07:00 (terça) e outro 19:00–19:45 (quarta)
      insertAppointment({
        contactName: early,
        startAt: clinicLocalToIso(TUE, "06:30"),
        endAt: clinicLocalToIso(TUE, "07:00"),
      });
      insertAppointment({
        contactName: late,
        startAt: clinicLocalToIso(WED, "19:00"),
        endAt: clinicLocalToIso(WED, "19:45"),
      });
      await page.reload();

      // Então a grade estica, em horas cheias, de 06:00 a 20:00
      const tueCol = await boxOf(dayColumn(page, TUE), "coluna de terça esticada");
      const wedCol = await boxOf(dayColumn(page, WED), "coluna de quarta esticada");
      expect(
        Math.abs(tueCol.y - (await hourLineY(page, 6))),
        "topo da grade na linha de 06:00",
      ).toBeLessThanOrEqual(PX);
      await expect(ruler("20:00")).toHaveCount(0);
      const hour = await hourHeight();
      const end = (await hourLineY(page, 19)) + hour;
      expect(
        Math.abs(tueCol.y + tueCol.height - end),
        "base da grade em 20:00",
      ).toBeLessThanOrEqual(PX);

      // E cada encaixe aparece inteiro, dentro da coluna e na posição do seu horário
      const earlyBox = await boxOf(
        dayColumn(page, TUE).locator("[data-status]").filter({ hasText: early }),
        "encaixe 06:30–07:00",
      );
      expectInsideColumn(earlyBox, tueCol, "encaixe 06:30–07:00");
      await expectSpan(page, earlyBox, "06:30", "07:00", "encaixe 06:30–07:00");

      const lateBox = await boxOf(
        dayColumn(page, WED).locator("[data-status]").filter({ hasText: late }),
        "encaixe 19:00–19:45",
      );
      expectInsideColumn(lateBox, wedCol, "encaixe 19:00–19:45");
      const nineteen = await hourLineY(page, 19);
      expect(
        Math.abs(lateBox.y - nineteen),
        `19:00–19:45: topo ${lateBox.y} vs linha 19:00 ${nineteen}`,
      ).toBeLessThanOrEqual(PX);
      expect(
        Math.abs(lateBox.height - hour * 0.75),
        `19:00–19:45: altura ${lateBox.height} vs 45 min ${hour * 0.75}`,
      ).toBeLessThanOrEqual(PX);
    } finally {
      deleteAppointmentsByContactName(early);
      deleteAppointmentsByContactName(late);
    }
  });
});
