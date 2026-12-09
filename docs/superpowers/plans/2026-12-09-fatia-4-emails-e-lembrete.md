# Fatia 4 — E-mails e lembrete — Plano de implementação

> **Para agentes:** SUB-SKILL: `superpowers:subagent-driven-development`, com os papéis do
> `CLAUDE.md` §3 (implementador ≠ testador). Passos com checkbox.

**Goal:** a dentista recebe e-mail a cada pedido novo; o paciente com e-mail recebe cada mudança e o
lembrete das 07:00.

**Architecture:** `NotificationsModule` novo, que só ouve `appointment.*`, lê agendamentos pela porta
`AppointmentReader` e usa a tabela `Notification` como outbox, com um despachante com retentativa e um
planejador de lembretes. O envio fica atrás da porta `EmailSender` (provedor, Mailpit, falso).

**Tech Stack:** a atual, mais Mailpit no `docker-compose.yml` (tag exata) e `@nestjs/event-emitter@3.1.0`
(se ainda não instalado). Sem SDK de provedor, sem `nodemailer`, sem biblioteca de template.

**Spec:** `docs/superpowers/specs/2026-10-28-agenda-e-agendamento-design.md` (§4.7 RN-60..64, §5, §6.8,
§8 fatia 4, §9.6, §9.7). Arquitetura §2.1–2.4, §2.9, §2.10, §7.4, §9, §11. Guia §6 "Fatia 4".

## Decisão do usuário (2026-12-09)

O que depender dele (provedor, domínio, contas, gasto) fica **simulado**; nenhuma conta externa é
criada e as perguntas vão juntas no final (seção "Perguntas em aberto").

## Global Constraints

- As do `CLAUDE.md` §4.1. Nenhum endereço, nome, corpo de e-mail ou token em log ou `lastError`.
- `notifications/**` só importa do `scheduling` o que está em `scheduling/contracts/**` (regra de lint
  `no-restricted-imports`) e só lê/escreve a tabela `Notification`.
- Eventos depois do commit; listener com `try/catch` que loga e engole: e-mail nunca vira erro HTTP.
- `Notification.createdAt` sempre do `Clock` (RN-63). `dedupeKey`: `${kind}:${auditEventId}` e
  `reminder:${appointmentId}:${startAtISO}`.
- Backoff 1, 5, 15, 60 min; a 5ª falha vira `FAILED`. Reserva de 5 min, lote de 20, `FOR UPDATE SKIP
  LOCKED` com `$queryRaw` de template tag.
- Assunto fixo por tipo, sem dado do paciente; HTML e texto puro; `notes` nunca vai em e-mail; nenhum
  dado do paciente em cabeçalho; datas no fuso da clínica ("segunda-feira, 9 de novembro, 08:00").
- `EMAIL_SENDER=provider|mailpit|fake`; em produção, diferente de `provider` ou sem
  `EMAIL_PROVIDER_API_KEY` derruba o boot. `fake` no `.env.test`. Env novas nos `.env*.example` no mesmo
  commit (arquitetura §9).
- Docker só fica de pé enquanto há teste rodando (`docker compose up -d` antes, `docker compose stop`
  depois). Nunca `down -v`.
- Testes nunca enviam e-mail real nem chamam rede externa.

## Review Focus

1. **Duas instâncias do despachante ao mesmo tempo:** cada notificação é enviada uma vez (T3).
2. **Agendamento expurgado ou sem e-mail entre o planejamento e o envio:** a linha é descartada ou
   marcada `SKIPPED_STALE`, sem erro e sem retentativa infinita (T3).
3. **Provedor lento (sem resposta):** timeout de 10 s conta como falha; o job não fica preso (T2).
4. **Nome com `<script>`, aspas, quebra de linha ou muito longo:** escapado no HTML, sem injetar
   cabeçalho (T1).
5. **Cancelamento por prazo (T5b) pelo link:** paciente recebe o aviso de prazo, a dentista não recebe
   "paciente cancelou" (T1, T3).

---

### Task 1: Domínio puro — plano, lembrete, retentativa e templates (U)

**Files:** Create `apps/api/src/notifications/domain/{notification-kind,notification-plan,reminder-schedule,retry-policy}.ts`
e `domain/templates/{html,render-email}.ts`; specs ao lado.

**Interfaces — Produces:**

```ts
type NotificationKind = 'request_received' | 'dentist_new_request' | 'confirmed' | 'direct_booking'
  | 'rejected' | 'cancelled_timeout' | 'cancelled_block' | 'cancelled_dentist'
  | 'patient_cancelled_confirmation' | 'dentist_patient_cancelled' | 'rescheduled' | 'reminder';
type PlanInput =
  | { event: 'requested' | 'rejected' | 'expired' | 'contact_updated' }
  | { event: 'confirmed'; via: 'DIRECT' | 'APPROVAL'; notifyPatient: boolean }
  | { event: 'cancelled'; reason: 'PATIENT' | 'DENTIST' | 'BLOCK' | 'APPROVAL_TIMEOUT'; notifyPatient: boolean }
  | { event: 'rescheduled'; notifyPatient: boolean };
planNotifications(input: PlanInput, hasPatientEmail: boolean): NotificationKind[]
isDentistKind(kind: NotificationKind): boolean
reminderDueAt(startAt: Date, timeZone: string): Date
isReminderDue(input: { status: string; contactEmail: string | null; startAt: Date; now: Date;
  reminderAlreadyPlanned: boolean; scheduleEmailAfterDue: boolean }, timeZone: string): boolean
afterFailure(attempts: number, now: Date): { status: 'PENDING'; nextAttemptAt: Date } | { status: 'FAILED' }
interface EmailData { contactName: string; startAt: Date; procedureName: string | null;
  cancelUrl: string | null; panelUrl: string | null; rejectionMessage: string | null;
  suggestedStartAt: Date | null; clinic: { name: string; phone: string; address: string } }
renderEmail(kind: NotificationKind, data: EmailData): { subject: string; text: string; html: string }
```

**CA:** 4.3, 4.4, 4.5 (plano); 4.6, 4.7, 4.11, 4.16–4.18 (lembrete, parte pura); 4.13, 4.15, 4.19
(templates). Tabela evento → tipos: arquitetura §2.10. Paciente recebe o primeiro nome; a dentista, o
nome completo e `panelUrl`.

- [ ] Testes `[CA-x.y]` vermelhos contra o esqueleto.
- [ ] Implementar; `pnpm --filter api test` verde; commit.

### Task 2: Porta `EmailSender`, adaptadores e configuração (U)

**Files:** Create `apps/api/src/notifications/infra/{email-sender,fake.email-sender,mailpit.email-sender,provider.email-sender,email-config}.ts`.
Modify `docker-compose.yml` (serviço `mailpit`, `axllent/mailpit:v1.31.4`, portas 1025 e 8025),
`apps/api/.env.example`, `.env.test.example`, boot de produção.

**Interfaces — Produces:**

```ts
interface EmailMessage { to: string; subject: string; text: string; html: string; replyTo: string; idempotencyKey: string }
interface EmailSender { send(message: EmailMessage): Promise<void> }      // token EMAIL_SENDER
class EmailSendError extends Error { constructor(readonly status: number | null) }
class FakeEmailSender implements EmailSender { sent: EmailMessage[]; failNext(n: number): void }
loadEmailConfig(env: NodeJS.ProcessEnv): EmailConfig   // lança em produção sem provider/chave
```

`provider` é **simulado**: `fetch` no formato da API da Resend (`POST https://api.resend.com/emails`,
header `Idempotency-Key`), testado só com `fetch` falso; a ADR 027 continua "Proposta". `MAIL_FROM`,
`MAIL_REPLY_TO`, `DENTIST_NOTIFICATION_EMAIL`, `CLINIC_NAME`, `CLINIC_ADDRESS`, `WEB_BASE_URL` com
valores de exemplo.

**CA:** 4.15 (remetente, reply-to), 4.20 (porta); Review Focus 3 (timeout 10 s). Conferir o formato do
`POST /api/v1/send` na documentação da tag do Mailpit.

- [ ] Testes vermelhos; implementar; unit verde; commit.

### Task 3: Outbox, listener, despachante e lembrete (I + E)

**Files:** Create `apps/api/src/scheduling/contracts/appointment-reader.ts`,
`apps/api/src/scheduling/infra/prisma-appointment-reader.ts`,
`apps/api/src/notifications/{notifications.module,application/{appointment-events.listener,notification-dispatcher.service,reminder-planner.service},infra/notification.repository,jobs/{dispatch,reminder}.job}.ts`.
Modify `app.module.ts`, `scheduling.module.ts` (exporta o reader), `eslint.config.mjs`.

**Interfaces — Consumes:** Tasks 1 e 2. **Produces:**

```ts
interface AppointmentSnapshot { id: string; status: string; startAt: Date; endAt: Date; contactName: string;
  contactEmail: string | null; procedureName: string | null; cancellationToken: string | null;
  rejectionMessage: string | null; suggestedStartAt: Date | null }
interface AppointmentReader { getSnapshot(id: string): Promise<AppointmentSnapshot | null>;
  listConfirmedStartingBetween(from: Date, to: Date): Promise<AppointmentSnapshot[]> }   // token APPOINTMENT_READER
NotificationDispatcherService.run(now: Date): Promise<{ sent: number; failed: number; skipped: number }>
ReminderPlannerService.run(now: Date): Promise<{ planned: number }>
```

Jobs: lembrete a cada 15 min, despacho a cada 1 min, com `JobRunner` e log `job.finished`.

**CA:** 4.1 (e-mail da dentista), 4.2–4.5, 4.8–4.12, 4.16–4.18, 4.20; Review Focus 1, 2, 5.
Arquitetura §2.10 (reserva, revalidação do lembrete no envio).

- [ ] Testes int/e2e vermelhos; implementar; unit + int + e2e da tarefa verdes (despacho concorrente 10×); commit.

### Task 4: `?next=` no login, `/ops/status` e aviso de falha (E + W + P)

**Files:** Modify a página de login e `apps/web/src/app/api/refresh-and-continue/route.ts` (extrair
`getSafeRedirectPath` para `apps/web/src/lib/safe-redirect.ts`), `apps/web/src/proxy.ts` (leva o caminho
em `next`), painel. Create `apps/api/src/notifications/http/ops-status.controller.ts`.

**Interfaces — Produces:** `GET /ops/status` autenticado →
`{ failedNotifications: number; oldestPendingAt: string | null; jobs: { job: string; finishedAt: string }[] }`
(entra em `KNOWN_AUTHENTICATED_ROUTES`). No painel, um aviso quando `failedNotifications > 0`, lido no
navegador **uma vez por carga** (cuidado com o limite de 100/min por rota).

**CA:** 4.1 (link abre o pedido depois do login; `next` de outra origem cai em `/dashboard`).

- [ ] Testes vermelhos; implementar; Vitest, e2e e Playwright da tarefa verdes; commit.

### Task 5: Dívidas da fatia 3

- Teste da corrida aprovar × `ApprovalDeadlineSweeper.run` real e aprovar × aprovar (I1 da revisão final).
- Nome aparado antes de medir nos DTOs de marcação direta, edição de contato e `PATCH /patients/:id`
  (validador comum com o DTO público).
- Boot de produção recusa `SCHEDULER_ENABLED=false`; `TURNSTILE_SECRET_KEY` usada com `trim()`.
- JSON com profundidade acima de 32 → 400, não 500.
- `getCurrentUser`: 5xx em `/auth/me` não manda para o login; documentar o retorno `null` (arquitetura §3.3).

- [ ] Um teste que falha para cada item; corrigir; verde; commit.

### Task 6: Fechamento da fatia

- [ ] Rastreabilidade: só CA-2.4 e CA-4.14 (manual) sem teste.
- [ ] Regressão completa (guia §4.8), corridas 20×, checklist de segurança guia §6 "Fatia 4".
- [ ] Passeio automático com Mailpit: pedir pelo site, ver os e-mails na API do Mailpit.
- [ ] Revisão final (Opus). Docs, ADR do `NotificationsModule`, `.env*.example`.
- [ ] CI verde, PR. **Merge só com a aprovação do usuário.** Portão de go-live continua fechado.

## Cobertura CA → task

4.1 T3, T4 · 4.2 T3 · 4.3–4.5 T1, T3 · 4.6, 4.7 T1 · 4.8–4.10 T3 · 4.11 T1, T3 · 4.12 T3 ·
4.13 T1 · 4.14 manual (go-live) · 4.15 T1, T2 · 4.16–4.18 T1, T3 · 4.19 T1 · 4.20 T2, T3

## Perguntas em aberto (entregar ao usuário no final)

1. Provedor de e-mail: Resend (recomendado, plano gratuito a conferir), Brevo ou Amazon SES?
2. O domínio `draeloisapaiva.com.br` já está registrado? Quem mexe no DNS?
3. Qual caixa recebe os avisos da dentista e qual é o `Reply-To` da clínica?
4. Nome, endereço e telefone da clínica como devem aparecer nos e-mails; CNPJ do aviso de privacidade.
5. Hospedagem (precisa de processo que não durma).
6. Conta do Cloudflare Turnstile para as chaves reais.
7. Lista de procedimentos do site: cache de 60 s (recomendado) ou busca no navegador?
8. Lista real de procedimentos e durações.
