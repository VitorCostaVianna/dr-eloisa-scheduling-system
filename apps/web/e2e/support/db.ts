import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { resolve } from "node:path";

export const API_DIR = resolve(__dirname, "../../../api");

/** Variáveis do `.env.test` da API (banco `agendamento_test`, credenciais do seed). */
export function loadApiTestEnv(): Record<string, string> {
  const parsed = parseEnv(readFileSync(resolve(API_DIR, ".env.test"), "utf8"));
  return Object.fromEntries(
    Object.entries(parsed).filter(
      (e): e is [string, string] => typeof e[1] === "string",
    ),
  );
}

/** Recusa qualquer banco cujo nome não termine em `_test` (nunca truncar o de dev). */
export function assertTestDatabaseUrl(url: string | undefined): void {
  let dbName = "";
  try {
    dbName = new URL(url ?? "").pathname.replace(/^\//, "");
  } catch {
    // cai na recusa abaixo
  }
  if (!dbName.endsWith("_test")) {
    throw new Error(
      `DATABASE_URL do e2e precisa apontar para um banco terminado em "_test" (recebido: "${dbName || "inválida/ausente"}").`,
    );
  }
}

function run(cmd: string, args: string[], env: Record<string, string>): void {
  execFileSync(cmd, args, {
    cwd: API_DIR,
    env: { ...process.env, ...env },
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

// Roda dentro do apps/api para reutilizar o @prisma/client já gerado lá (o web não o tem).
// A lista de tabelas vem de pg_tables (sem entrada externa), como no truncateAll da API.
const TRUNCATE_SCRIPT = `
const { PrismaClient, Prisma } = require('@prisma/client');
(async () => {
  const prisma = new PrismaClient();
  try {
    const rows = await prisma.$queryRaw\`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'\`;
    if (rows.length) {
      const list = rows.map((r) => '"' + r.tablename.replace(/"/g, '""') + '"').join(', ');
      await prisma.$executeRaw\`\${Prisma.raw('TRUNCATE ' + list + ' RESTART IDENTITY CASCADE')}\`;
    }
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
`;

/** Esvazia todas as tabelas (menos `_prisma_migrations`) do banco de teste. */
export function truncateAll(env: Record<string, string>): void {
  assertTestDatabaseUrl(env.DATABASE_URL);
  execFileSync(process.execPath, ["-e", TRUNCATE_SCRIPT], {
    cwd: API_DIR,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
}

export function migrateDeploy(env: Record<string, string>): void {
  assertTestDatabaseUrl(env.DATABASE_URL);
  run("pnpm", ["exec", "prisma", "migrate", "deploy"], env);
}

export function seed(env: Record<string, string>): void {
  assertTestDatabaseUrl(env.DATABASE_URL);
  run("pnpm", ["exec", "prisma", "db", "seed"], env);
}

// Insere um agendamento direto no banco (a fatia 1 não tem tela de marcar). Roda dentro do
// apps/api, como o truncate. Parâmetros por variável de ambiente (nada interpolado no script).
const INSERT_APPOINTMENT_SCRIPT = `
const { PrismaClient } = require('@prisma/client');
(async () => {
  const prisma = new PrismaClient();
  try {
    const a = JSON.parse(process.env.E2E_APPOINTMENT);
    const professional = await prisma.professional.findFirstOrThrow();
    // O seed não tem procedimentos: cria um Service de teste (prefixo "E2E ", apagado na limpeza).
    const service = a.procedureName
      ? await prisma.service.create({ data: { name: a.procedureName, durationMinutes: 30 } })
      : null;
    const patient = await prisma.patient.upsert({
      where: { phone: a.phone },
      update: {},
      create: { name: a.contactName, phone: a.phone },
    });
    await prisma.appointment.create({
      data: {
        professionalId: professional.id,
        patientId: patient.id,
        serviceId: service ? service.id : null,
        source: 'DENTIST',
        contactName: a.contactName,
        startAt: new Date(a.startAt),
        endAt: new Date(a.endAt),
        status: a.status,
      },
    });
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
`;

const DELETE_APPOINTMENTS_SCRIPT = `
const { PrismaClient } = require('@prisma/client');
(async () => {
  const prisma = new PrismaClient();
  try {
    const appts = await prisma.appointment.findMany({
      where: { contactName: process.env.E2E_CONTACT_NAME },
      select: { patientId: true, serviceId: true },
    });
    await prisma.appointment.deleteMany({ where: { contactName: process.env.E2E_CONTACT_NAME } });
    const patientIds = [...new Set(appts.map((x) => x.patientId).filter(Boolean))];
    const serviceIds = [...new Set(appts.map((x) => x.serviceId).filter(Boolean))];
    // Só apaga o que ficou órfão e o que é de teste (nunca um procedimento do seed).
    await prisma.patient.deleteMany({ where: { id: { in: patientIds }, appointments: { none: {} } } });
    await prisma.service.deleteMany({
      where: { id: { in: serviceIds }, name: { startsWith: 'E2E ' }, appointments: { none: {} } },
    });
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
`;

export interface TestAppointment {
  /** Único por teste: é a chave da limpeza. */
  contactName: string;
  /** Instantes ISO UTC (use `clinicLocalToIso`). */
  startAt: string;
  endAt: string;
  /** Se informado, cria um Service de teste com esse nome (use o prefixo "E2E "). */
  procedureName?: string;
  status?: "PENDING" | "CONFIRMED" | "COMPLETED" | "NO_SHOW";
}

/** Cria um agendamento (e o paciente) do dentista do seed no banco de teste. */
export function insertAppointment(appt: TestAppointment): void {
  const env = loadApiTestEnv();
  assertTestDatabaseUrl(env.DATABASE_URL);
  const phone = `+5531${String(Math.floor(Math.random() * 1e9)).padStart(9, "9")}`;
  execFileSync(process.execPath, ["-e", INSERT_APPOINTMENT_SCRIPT], {
    cwd: API_DIR,
    env: {
      ...process.env,
      ...env,
      E2E_APPOINTMENT: JSON.stringify({ status: "CONFIRMED", ...appt, phone }),
    },
    stdio: "inherit",
  });
}

/** Apaga os agendamentos criados por `insertAppointment` com esse nome, o paciente e o procedimento de teste. */
export function deleteAppointmentsByContactName(contactName: string): void {
  const env = loadApiTestEnv();
  assertTestDatabaseUrl(env.DATABASE_URL);
  execFileSync(process.execPath, ["-e", DELETE_APPOINTMENTS_SCRIPT], {
    cwd: API_DIR,
    env: { ...process.env, ...env, E2E_CONTACT_NAME: contactName },
    stdio: "inherit",
  });
}

// Bloqueio e desbloqueio de feriado direto no banco: os testes montam semanas fixas (ex.: a do
// CA-2.15) sem depender das validações da tela/API. Mesmo padrão do
// insertAppointment (roda no apps/api; parâmetros por variável de ambiente).
const SCHEDULE_FIXTURE_SCRIPT = `
const { PrismaClient } = require('@prisma/client');
(async () => {
  const prisma = new PrismaClient();
  try {
    const op = JSON.parse(process.env.E2E_SCHEDULE_OP);
    const professional = await prisma.professional.findFirstOrThrow();
    const professionalId = professional.id;
    // Data de calendário guardada como meia-noite UTC: mesma convenção de localDateToDbDate em
    // apps/api/src/common/time/clinic-time.ts (se ela mudar, este helper tem de mudar junto).
    const dbDate = (d) => new Date(d + 'T00:00:00.000Z');
    if (op.kind === 'insertBlock') {
      await prisma.scheduleBlock.create({
        data: { professionalId, startAt: new Date(op.startAt), endAt: new Date(op.endAt), reason: op.reason },
      });
    } else if (op.kind === 'deleteBlocks') {
      await prisma.scheduleBlock.deleteMany({ where: { professionalId, reason: op.reason } });
    } else if (op.kind === 'insertOverride') {
      await prisma.holidayOverride.create({ data: { professionalId, date: dbDate(op.date) } });
    } else if (op.kind === 'deleteOverride') {
      await prisma.holidayOverride.deleteMany({ where: { professionalId, date: dbDate(op.date) } });
    } else {
      throw new Error('operação desconhecida: ' + op.kind);
    }
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
`;

type ScheduleOp =
  | { kind: "insertBlock"; startAt: string; endAt: string; reason: string }
  | { kind: "deleteBlocks"; reason: string }
  | { kind: "insertOverride"; date: string }
  | { kind: "deleteOverride"; date: string };

function runScheduleOp(op: ScheduleOp): void {
  const env = loadApiTestEnv();
  assertTestDatabaseUrl(env.DATABASE_URL);
  execFileSync(process.execPath, ["-e", SCHEDULE_FIXTURE_SCRIPT], {
    cwd: API_DIR,
    env: { ...process.env, ...env, E2E_SCHEDULE_OP: JSON.stringify(op) },
    stdio: "inherit",
  });
}

/** Cria um bloqueio [startAt, endAt) (ISO UTC, use `clinicLocalToIso`) da dentista do seed. */
export function insertBlock(block: { startAt: string; endAt: string; reason: string }): void {
  runScheduleOp({ kind: "insertBlock", ...block });
}

/** Apaga os bloqueios com esse motivo (use um motivo único por teste). */
export function deleteBlocksByReason(reason: string): void {
  runScheduleOp({ kind: "deleteBlocks", reason });
}

/** Desbloqueia o feriado `date` ('YYYY-MM-DD'), sem passar pela validação da API. */
export function insertHolidayOverride(date: string): void {
  runScheduleOp({ kind: "insertOverride", date });
}

/** Desfaz o desbloqueio de `date` (não falha se não existir). */
export function deleteHolidayOverride(date: string): void {
  runScheduleOp({ kind: "deleteOverride", date });
}

// Procedimento ativo da dentista do seed, direto no banco (o seed não tem procedimentos).
// Mesmo padrão dos helpers acima; o nome deve começar com "E2E " (a limpeza só apaga esses).
const PROCEDURE_FIXTURE_SCRIPT = `
const { PrismaClient } = require('@prisma/client');
(async () => {
  const prisma = new PrismaClient();
  try {
    const op = JSON.parse(process.env.E2E_PROCEDURE_OP);
    if (!op.name.startsWith('E2E ')) throw new Error('procedimento de teste precisa do prefixo "E2E "');
    if (op.kind === 'insert') {
      const professional = await prisma.professional.findFirstOrThrow();
      await prisma.service.create({
        data: {
          name: op.name,
          durationMinutes: op.durationMinutes,
          professionals: { connect: { id: professional.id } },
        },
      });
    } else if (op.kind === 'delete') {
      await prisma.service.deleteMany({ where: { name: op.name, appointments: { none: {} } } });
    } else {
      throw new Error('operação desconhecida: ' + op.kind);
    }
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
`;

function runProcedureOp(op: { kind: "insert"; name: string; durationMinutes: number } | { kind: "delete"; name: string }): void {
  const env = loadApiTestEnv();
  assertTestDatabaseUrl(env.DATABASE_URL);
  execFileSync(process.execPath, ["-e", PROCEDURE_FIXTURE_SCRIPT], {
    cwd: API_DIR,
    env: { ...process.env, ...env, E2E_PROCEDURE_OP: JSON.stringify(op) },
    stdio: "inherit",
  });
}

/** Cria um procedimento ativo, vinculado à dentista do seed. Nome com prefixo "E2E ". */
export function insertProcedure(name: string, durationMinutes: number): void {
  runProcedureOp({ kind: "insert", name, durationMinutes });
}

/** Apaga o procedimento de teste com esse nome, se não tiver agendamentos (não falha se não existir). */
export function deleteProceduresByName(name: string): void {
  runProcedureOp({ kind: "delete", name });
}

const DELETE_PATIENT_SCRIPT = `
const { PrismaClient } = require('@prisma/client');
(async () => {
  const prisma = new PrismaClient();
  try {
    await prisma.patient.deleteMany({
      where: { phone: process.env.E2E_PATIENT_PHONE, appointments: { none: {} } },
    });
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
`;

/**
 * Apaga o paciente com esse telefone (E.164, ex.: "+5511988887777") se ele não tiver
 * agendamentos. Garante a premissa "telefone novo" de um teste que usa um número fixo.
 */
export function deletePatientByPhone(phoneE164: string): void {
  const env = loadApiTestEnv();
  assertTestDatabaseUrl(env.DATABASE_URL);
  execFileSync(process.execPath, ["-e", DELETE_PATIENT_SCRIPT], {
    cwd: API_DIR,
    env: { ...process.env, ...env, E2E_PATIENT_PHONE: phoneE164 },
    stdio: "inherit",
  });
}

// Agendamento com link de cancelamento (fatia 3), direto no banco: o POST público aceita 2/min
// por IP na suíte inteira. O procedimento, se houver, já existe (`insertProcedure`).
const INSERT_LINKED_SCRIPT = `
const { PrismaClient } = require('@prisma/client');
(async () => {
  const prisma = new PrismaClient();
  try {
    const a = JSON.parse(process.env.E2E_LINKED);
    const professional = await prisma.professional.findFirstOrThrow();
    const service = a.procedureName
      ? await prisma.service.findFirstOrThrow({ where: { name: a.procedureName } })
      : null;
    const patient = await prisma.patient.create({ data: { name: a.patientName ?? a.contactName, email: a.patientEmail ?? null, phone: a.phone } });
    await prisma.appointment.create({
      data: {
        professionalId: professional.id,
        patientId: patient.id,
        serviceId: service ? service.id : null,
        source: 'PUBLIC',
        contactName: a.contactName,
        contactEmail: a.contactEmail,
        notes: a.notes,
        cancellationToken: a.cancellationToken,
        startAt: new Date(a.startAt),
        endAt: new Date(a.endAt),
        status: a.status,
        createdAt: a.createdAt ? new Date(a.createdAt) : undefined,
      },
    });
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
`;

export interface LinkedAppointment {
  /** Único por teste: é a chave da limpeza (`deleteAppointmentsByContactName`). */
  contactName: string;
  phone: string;
  contactEmail: string;
  notes: string;
  cancellationToken: string;
  startAt: string;
  endAt: string;
  status: "PENDING" | "CONFIRMED";
  createdAt?: string;
  procedureName?: string;
  /** Cadastro diferente do contato do pedido (RN-15); omitido = mesmo nome, sem e-mail. */
  patientName?: string;
  patientEmail?: string;
}

export function insertLinkedAppointment(appt: LinkedAppointment): void {
  const env = loadApiTestEnv();
  assertTestDatabaseUrl(env.DATABASE_URL);
  execFileSync(process.execPath, ["-e", INSERT_LINKED_SCRIPT], {
    cwd: API_DIR,
    env: { ...process.env, ...env, E2E_LINKED: JSON.stringify(appt) },
    stdio: "inherit",
  });
}

// Lê (e, com E2E_CREATED_AT, antes envelhece) o agendamento do link.
const LINKED_STATE_SCRIPT = `
const { PrismaClient } = require('@prisma/client');
(async () => {
  const prisma = new PrismaClient();
  try {
    const where = { cancellationToken: process.env.E2E_TOKEN };
    if (process.env.E2E_CREATED_AT) {
      await prisma.appointment.update({ where, data: { createdAt: new Date(process.env.E2E_CREATED_AT) } });
    }
    const a = await prisma.appointment.findUniqueOrThrow({
      where,
      select: {
        status: true, cancelledBy: true, cancelReason: true, updatedAt: true,
        serviceId: true, startAt: true, endAt: true, rejectionMessage: true, suggestedStartAt: true,
        patient: { select: { name: true, email: true } },
        _count: { select: { events: true } },
      },
    });
    const { _count, ...state } = a;
    process.stdout.write(JSON.stringify({ ...state, events: _count.events }));
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
`;

export interface LinkedState {
  status: string;
  cancelledBy: string | null;
  cancelReason: string | null;
  updatedAt: string;
  events: number;
  serviceId: string | null;
  startAt: string;
  endAt: string;
  rejectionMessage: string | null;
  suggestedStartAt: string | null;
  /** Cadastro do paciente (RN-15). */
  patient: { name: string; email: string | null };
}

function linkedState(token: string, createdAt = ""): LinkedState {
  const env = loadApiTestEnv();
  assertTestDatabaseUrl(env.DATABASE_URL);
  const out = execFileSync(process.execPath, ["-e", LINKED_STATE_SCRIPT], {
    cwd: API_DIR,
    env: { ...process.env, ...env, E2E_TOKEN: token, E2E_CREATED_AT: createdAt },
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
  });
  return JSON.parse(out) as LinkedState;
}

export function readAppointmentByToken(token: string): LinkedState {
  return linkedState(token);
}

/** Muda o `createdAt` (ex.: faz vencer o prazo das 24h com a página já aberta). */
export function setAppointmentCreatedAt(token: string, createdAt: string): void {
  linkedState(token, createdAt);
}

// Fatia 4: id do agendamento (link do e-mail) e linhas FAILED da outbox (aviso do painel).
// Mesmo padrão dos helpers acima.
const OPS_FIXTURE_SCRIPT = `
const { PrismaClient } = require('@prisma/client');
(async () => {
  const prisma = new PrismaClient();
  try {
    const op = JSON.parse(process.env.E2E_OPS_OP);
    if (op.kind === 'appointmentId') {
      const a = await prisma.appointment.findUniqueOrThrow({
        where: { cancellationToken: op.token },
        select: { id: true },
      });
      process.stdout.write(a.id);
    } else if (op.kind === 'insertFailed') {
      const now = new Date();
      await prisma.notification.create({
        data: { kind: 'request_received', dedupeKey: op.dedupeKey, status: 'FAILED', attempts: 5, nextAttemptAt: now, createdAt: now },
      });
    } else if (op.kind === 'deleteAllFailed') {
      await prisma.notification.deleteMany({ where: { status: 'FAILED' } });
    } else {
      throw new Error('operação desconhecida: ' + op.kind);
    }
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
`;

function runOpsOp(
  op:
    | { kind: "appointmentId"; token: string }
    | { kind: "insertFailed"; dedupeKey: string }
    | { kind: "deleteAllFailed" },
): string {
  const env = loadApiTestEnv();
  assertTestDatabaseUrl(env.DATABASE_URL);
  return execFileSync(process.execPath, ["-e", OPS_FIXTURE_SCRIPT], {
    cwd: API_DIR,
    env: { ...process.env, ...env, E2E_OPS_OP: JSON.stringify(op) },
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
  });
}

export function appointmentIdByToken(token: string): string {
  return runOpsOp({ kind: "appointmentId", token });
}

/** Uma `Notification` em `FAILED`, sem agendamento. */
export function insertFailedNotification(dedupeKey: string): void {
  runOpsOp({ kind: "insertFailed", dedupeKey });
}

export function deleteFailedNotifications(): void {
  runOpsOp({ kind: "deleteAllFailed" });
}
