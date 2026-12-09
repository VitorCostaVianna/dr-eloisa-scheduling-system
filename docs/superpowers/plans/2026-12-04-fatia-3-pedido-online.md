# Fatia 3 — Pedido online — Plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: `superpowers:subagent-driven-development`, com os papéis
> do `CLAUDE.md` §3 (implementador ≠ testador). Passos com checkbox (`- [ ]`).

**Objetivo:** o paciente pede horário pelo site e cancela por link; a dentista aprova ou recusa no
painel; prazos e expurgo rodam sozinhos. Nada vai ao ar antes da fatia 4 (portão de go-live).

**Arquitetura:** domínio puro primeiro (prazos, guardas T1–T8, T10, T13, expurgo), depois os casos
de uso em `SchedulingModule` (T1, decisões da dentista, cancelamento pelo link, jobs) e por último
as telas. Mesmas garantias das fatias 1–2: `lockSchedule` + exclusion constraint + `updateMany`
condicional + `AppointmentEvent` na mesma transação + eventos depois do commit.

**Stack:** a atual, mais `@nestjs/schedule@6.1.3` (ADR 023) e o widget do Cloudflare Turnstile no
web (script, sem pacote npm).

**Spec:** `docs/superpowers/specs/2026-10-28-agenda-e-agendamento-design.md` (§4.2–4.7, §5, §8 fatia
3, §10). Arquitetura §2.3, §2.5, §2.7–2.9, §3, §5, §7.3. Guia §3, §4, §5, §6 "Fatia 3", §7.

## Antes de começar

- [ ] Usuário leu e aprovou este plano.
- [ ] Branch `fatia-3-pedido-online` (criada). Nunca commitar no `main`.
- [ ] Usuário disse se autoriza um commit por tarefa aceita.
- [ ] `docker compose up -d` e Postgres saudável.

**Ciclo por tarefa** (CLAUDE.md §3.3, 3 rodadas): implementador (Sonnet) faz o esqueleto → testador
(Sonnet) escreve os `[CA]` vermelhos → implementador faz passar → veredito + revisão (Opus). Por
tarefa roda-se typecheck, lint, unit e os testes da tarefa; regressão completa e corridas 20× no
fechamento, ou antes se a tarefa mexer em schema, guards, módulo base ou `shared-types` amplo.
Nunca dois agentes em int/e2e/Playwright ao mesmo tempo.

## Restrições globais

- As do `CLAUDE.md` §4.1, sem repetir aqui.
- Rotas públicas novas, e só estas (spec §7, arquitetura §5): `POST /public/appointments` (2/min **e**
  5/h por IP), `POST /public/cancellation/lookup` e `/confirm` (10/min). Cada uma entra na lista do
  e2e CA-1.22; as autenticadas novas entram em `KNOWN_AUTHENTICATED_ROUTES`.
- Códigos novos (receita 3.11 inteira): 409 `SLOT_UNAVAILABLE` (sem `details`), 422
  `BOOKING_NOT_ALLOWED` (sem `details`; `message` = frase da RN-18 com `CLINIC_PHONE`), 404
  `INVALID_LINK` (corpo idêntico sempre), 409 `APPROVAL_EXPIRED` (`{ currentStatus }`), 422
  `CAPTCHA_FAILED`.
- Limites: nome 2–100, e-mail ≤ 254, observação ≤ 500, justificativa ≤ 500, no máximo 2 `PENDING`
  futuros por telefone, token do link ≤ 256 caracteres no DTO (sem validar formato).
- Prazo de 24h e corte de 7 dias são tempo absoluto (ms), com `now` do `Clock`.
- Ordem do pedido público: honeypot → chave → captcha → transação (RN-17).
- Env novas, no mesmo commit nos `.env*.example`: `SCHEDULER_ENABLED` (`false` no `.env.test`),
  `TURNSTILE_SECRET_KEY` (ausente em produção derruba o boot), `CLINIC_PHONE`,
  `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. Dev e CI usam as chaves de teste da Cloudflare
  (`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA`).
- Testes de API nunca chamam a Cloudflare: `CaptchaVerifier` falso (`'test-pass'` passa).
- Só o Turnstile como script de terceiros, só em `/agendar`.

## Foco da revisão

1. **Provedor de captcha fora do ar, lento (timeout 5 s) ou respondendo lixo:** 422
   `CAPTCHA_FAILED`, nada criado, nunca 500 nem aceitação (T3).
2. **Retry depois do sucesso com o token de captcha já gasto** e a mesma `idempotencyKey`: mesma
   resposta, porque a chave vem antes do captcha (T3).
3. **Um pedido que falha no meio do job** não impede os demais da mesma rodada; o job loga contagens
   sem dado pessoal (T6).
4. **Aprovar mantendo um procedimento desativado depois do pedido:** aceito; trocar para outro
   desativado ou inexistente: 422 `PROCEDURE_INACTIVE` (T4).
5. **`/cancelar` sem fragmento, com fragmento vazio ou truncado:** tela de "link inválido", sem erro
   no console e sem requisição com token vazio (T8).

## Mapa de arquivos

| Área | Criar | Modificar |
|---|---|---|
| `shared-types` | `public-booking.ts` | `error-codes.ts`, `constants.ts`, `schemas.ts`, `index.ts`, `appointments.ts` |
| api domínio | `purge-policy.ts` | `appointment-rules.ts`, `block-impact.ts` |
| api application | `public-booking`, `patient-cancellation`, `approve-appointment`, `reject-appointment`, `reject-batch`, `pending-list`, `update-patient`, `approval-deadline.sweeper`, `appointment-purge` (`.service.ts`/`.ts`) | `edit-appointment-contact`, `schedule-config`, `appointment-detail`, `calendar` |
| api infra | `captcha/{captcha-verifier,turnstile-verifier,fake-captcha-verifier}.ts` | `appointment.repository.ts`, `patient.repository.ts` |
| api http/jobs | `public/public-appointments.controller.ts`, `public/public-cancellation.controller.ts`, `jobs/{approval-deadline,purge}.job.ts`, DTOs | `appointments.controller.ts`, `patients.controller.ts`, `app.module.ts`, `scheduling.module.ts`, `error-codes.ts` |
| web | `(public)/agendar`, `(public)/cancelar`, `(public)/privacidade`, `dashboard/pedidos`, `dashboard/pedidos/[id]`, `lib/public-fetch.ts` | `(public)/page.tsx`, `(public)/layout.tsx`, `dashboard/layout.tsx`, detalhe do agendamento, `api-errors.ts`, `next.config.ts` |

---

### Tarefa 1: Fundação — contratos, códigos de erro, scheduler e env

**Produz:**
- `ErrorCode` com os 5 códigos novos; mensagens pt-BR em `error-codes.ts` e `api-errors.ts`.
- `shared-types/public-booking.ts`:
  `PublicBookingRequest { idempotencyKey; startAt; serviceId?; name; phone; email; notes?; captchaToken; website }`,
  `PublicBookingResponse { id; status: 'PENDING'; startAt; endAt; cancellationToken }`,
  `CancellationLookupResponse { startAt; endAt; procedureName: string | null; status; cancelReason?; canCancel: boolean }`,
  `CancellationConfirmResponse { status: 'CANCELLED'; cancelReason }`,
  `ApproveRequest { serviceId?; durationMinutes? }`, `RejectRequest { rejectionMessage?; suggestedStartAt? }`,
  `RejectBatchRequest { ids: string[] }`,
  `PendingAppointmentDto { id; startAt; endAt; createdAt; serviceId: string|null; procedureName: string|null; contactName; deadline: { kind: 'AUTO_CANCEL' | 'EXPIRES'; at: string }; differs: { name: boolean; email: boolean } }`.
- `publicBookingFormSchema` (Zod) com a tabela de exemplos válidos/inválidos rodando contra DTO e schema.
- `DentistAction` ganha `'APPROVE'` e `'REJECT'`.
- `@nestjs/schedule@6.1.3` exato; `ScheduleModule.forRoot()` só se `SCHEDULER_ENABLED !== 'false'`.

- [ ] Conferir idade/CJS da dependência (guia §3.10) e instalar com `-E`.
- [ ] e2e de `status` + `code` para cada código novo entra na tarefa que o emite; aqui, o unit de
  `error-codes.spec.ts` cobrindo os 5.
- [ ] Teste: com `SCHEDULER_ENABLED=false` o app de teste sobe sem registrar cron.
- [ ] Verificar: `pnpm typecheck && pnpm test`.

### Tarefa 2: Domínio puro — prazos, guardas e expurgo (U)

**Produz (em `appointment-rules.ts`, `now` sempre parâmetro):**

```ts
approvalDeadline(startAt: Date): Date                       // startAt − 24h
isLastMinuteRequest(createdAt: Date, startAt: Date): boolean // createdAt >= deadline (RN-24)
pendingOutcome(a: { createdAt: Date; startAt: Date }, now: Date): 'OPEN' | 'APPROVAL_TIMEOUT' | 'EXPIRED'
effectiveStatus(a: { status; createdAt; startAt; cancelReason? }, now): { status; cancelReason? }
patientCancelPath(a: { status; createdAt; startAt }, now): 'T5' | 'T5b' | 'T10' | 'DENIED'
assertCanApprove(a, now): void   // não PENDING → INVALID_STATE; pendingOutcome !== 'OPEN' → APPROVAL_EXPIRED
assertCanReject(a, now): void    // idem
assertCanEditContact(a, now): void // CONFIRMED como hoje; PENDING: pendingOutcome 'OPEN'
// purge-policy.ts
PURGEABLE_STATUSES = ['REJECTED','CANCELLED','EXPIRED'] as const
purgeCutoff(now: Date): Date     // now − 7 dias
```

`allowedDentistActions` passa a devolver `['APPROVE','REJECT','EDIT_CONTACT']` para `PENDING` aberto e
`[]` para vencido. `affectedByBlock` deixa de listar `PENDING` com `pendingOutcome !== 'OPEN'`.
A guarda e o `WHERE` do repositório usam `approvalDeadline`.

- [ ] Testes (relógio falso, `clinicInstant`): CA-3.13 (criado sáb 07/11 10:00 p/ seg 09/11 08:00:
  `OPEN` dom 07:59, `APPROVAL_TIMEOUT` dom 08:00); CA-3.15 (23h antes: `OPEN` 07:59:59, `EXPIRED`
  seg 08:00); CA-3.16 (exatamente 24h = em cima da hora); CA-3.32 (seg 08:30: um
  `APPROVAL_TIMEOUT`, outro `EXPIRED`); `patientCancelPath` nos 4 resultados, incluindo T5b depois
  do início; `purgeCutoff` na borda (7d exatos entra: `closedAt <= cutoff`); `PENDING` vencido fora
  de `affectedByBlock` (CA-3.34).
- [ ] Verificar: `pnpm --filter api test`.

### Tarefa 3: T1 — pedido público (I + E)

**CA:** 3.2–3.6, 3.8–3.10, 3.23–3.25; CA-3.7 (parte API: `Patient` intocado). **RN:** 10–19.
**Consome:** Tarefas 1–2; `computeAvailableStarts`/`isOfferableStart`, `normalizePhone`, `lockSchedule`, `generateCancellationToken`.

**Produz:**
- `interface CaptchaVerifier { verify(token: string): Promise<boolean> }` (`CAPTCHA_VERIFIER`);
  `TurnstileVerifier` (POST `siteverify`, timeout 5 s, qualquer falha → `false`, sem logar o token);
  `FakeCaptchaVerifier`.
- `PublicBookingService.create(input: PublicBookingInput): Promise<PublicBookingResponse>`:
  1. `website` preenchido → resposta falsa com o mesmo formato (UUID e token aleatórios, `startAt`/`endAt`
     do pedido), sem tocar no banco;
  2. chave existente → compara os campos normalizados (arquitetura §2.7): igual devolve o mesmo, diferente 422;
  3. captcha;
  4. transação: `lockSchedule` → repete a busca da chave → `isOfferableStart` com a duração do
     procedimento atual (senão `SLOT_UNAVAILABLE`) → limite RN-18 → `Patient` por telefone sem
     sobrescrever → `PENDING`/`PUBLIC` com token → evento `REQUESTED` (ator `PATIENT`);
     constraint → `SLOT_UNAVAILABLE`; `P2002` na chave → reler fora da tx;
  5. depois do commit, `appointment.requested`.
- Controller `@Public()`, `@Throttle({ default: { limit: 2, ttl: 60_000 }, hourly: { limit: 5, ttl: 3_600_000 } })`;
  `ThrottlerModule` com `default` (100/min) e `hourly` (10 000/h, arquitetura §5) nomeados (ADR 034).
- `test/support`: storage de throttler que lê o `FixedClock` (guia §4.3, CA-3.24); `X-Forwarded-For` próprio por teste.

- [ ] Testes: um `it` por CA acima; CA-3.5 com `Promise.allSettled` (um 201, um 409, uma linha);
  CA-3.10 em `it.each` com corpo `toEqual` entre os motivos; CA-3.8 compara o conjunto de chaves e o
  status; CA-3.9 assere que o corpo não contém telefone, número `2` solto, data nem "pedido";
  CA-3.25 assere as chaves exatas da resposta; Foco 1 e 2.
- [ ] Log capturado (padrão de `http-log-secrets`): sem nome, telefone, e-mail, observação ou token.
- [ ] Verificar: unit, int e e2e do arquivo; CA-1.22 atualizado; `pnpm typecheck`.

### Tarefa 4: Decisões da dentista (I + E)

**CA:** 3.7 (atualizar cadastro e divergência), 3.11, 3.12, 3.14, 3.22 (API), 3.26, 3.27, 3.31, 3.34. **RN:** 15, 20–22, 26, 38, 43.

**Produz:**
- `GET /appointments/pending` (ordenado por `startAt`, `PendingAppointmentDto[]`, vencidos fora) e `GET /appointments/pending/count` (`{ count }`).
- `POST /appointments/:id/approve` (T3): sem `durationMinutes` usa a do novo procedimento, ou mantém a
  atual; `validateManualDuration`; `lockById`; `updateMany` com `status: 'PENDING'` e a guarda de prazo
  no `WHERE` (arquitetura §2.8); sobreposição → 409 `APPOINTMENT_OVERLAP` lido fora da tx; 0 linhas →
  `APPROVAL_EXPIRED` ou `INVALID_STATE`; emite `appointment.confirmed` (`via: 'APPROVAL'`, `notifyPatient: true`).
- `POST /appointments/:id/reject` (T4): `rejectionMessage` ≤ 500 sem caracteres de controle (aceita
  quebra de linha, como `notes`), `suggestedStartAt` futuro (senão `START_IN_PAST`); `closedAt`.
- `POST /appointments/reject-batch` `{ ids }` (1–100): cada id em sua transação; resposta
  `{ rejected: string[]; skipped: { id; code }[] }`.
- `PATCH /appointments/:id/contact` passa a aceitar `PENDING` aberto (mantém prazo; token pela RN-38).
- `PATCH /patients/:id` `{ name?, email? | null }`: sem `phone` (400), não altera agendamentos.
- RN-43: prévia e criação de bloqueio ignoram `PENDING` vencido.

- [ ] Testes: um `it` por CA; corrida aprovar × job e aprovar × recusar (uma vence, um único
  `AppointmentEvent`); Foco 4; rotas novas em `KNOWN_AUTHENTICATED_ROUTES`; `professionalId` no corpo → 400.
- [ ] `ADR` nova se o formato do lote divergir da arquitetura §5; atualizar §5.

### Tarefa 5: Cancelamento pelo link (I + E)

**CA:** 3.18–3.21 (API), 3.28, 3.33. **RN:** 50, 51, 54.

**Produz:** `POST /public/cancellation/lookup` (estado efetivo, nunca grava) e `/confirm`:
`patientCancelPath` → T5/T10 (`PATIENT`) ou T5b; **T5b e T6 chamam a mesma
`AppointmentRepository.cancelForApprovalTimeout(tx, id, now): Promise<boolean>`**; `DENIED` → 409
`INVALID_STATE`; token inexistente/malformado → o mesmo `INVALID_LINK` pelo mesmo caminho de código.
DTO: `token` string 1–256. Resposta sem telefone, e-mail, observação ou nome.

- [ ] Testes: CA-3.19 em `it.each` por estado; CA-3.20 compara corpos inteiros; CA-3.28 (lookup não
  muda o banco; confirm grava `SYSTEM` + `APPROVAL_TIMEOUT`); CA-3.33 em `it.each` sobre os três
  `Content-Type` + `/auth/refresh` sem corpo; log capturado sem o token; corrida confirm × job.

### Tarefa 6: Jobs — prazo, expiração e expurgo (I)

**CA:** 3.13, 3.15–3.17, 3.29, 3.30, 3.32. **RN:** 23–25, 70, 71.

**Produz:**
- `ApprovalDeadlineSweeper.run(now: Date): Promise<{ cancelled: number; expired: number; failed: number }>`:
  `PENDING` com `startAt ≤ now + 24h`, uma transação por linha, eventos após o commit.
- `AppointmentPurgeService.run(now): Promise<{ purgedAppointments; purgedPatients }>` em uma transação
  (arquitetura §2.8: `lockSchedule`, `DELETE … RETURNING` por `closedAt ≤ purgeCutoff(now)`, paciente órfão).
  SQL cru só com template tag.
- `jobs/approval-deadline.job.ts` (a cada 5 min) e `jobs/purge.job.ts`
  (`@Cron('0 3 * * *', { timeZone: CLINIC_TIME_ZONE })`), flag `running`, log `job.finished` com contagens.

- [ ] Testes: CA-3.17 com duas execuções em paralelo (um evento por transição); CA-3.29 nas bordas
  7d+1min e 6d e com `CONFIRMED` antigo preservado; CA-3.30 com `Promise.allSettled([purge, pedido])`;
  Foco 3; trilha ordenada por `seq`.
- [ ] Confirmar no código que o job não registra cron com `SCHEDULER_ENABLED=false`.

### Tarefa 7: Web — site público de pedido (W + P)

**CA:** 3.1, 3.2, 3.3, 3.23 (tela). Ler `apps/web/AGENTS.md` e os docs do Next 16 antes.

**Produz:** `lib/public-fetch.ts` (`credentials: 'omit'`); `/agendar` (Server com `await connection()` +
`BookingWidget` client: procedimento → dias com horário → formulário → sucesso com link
`/cancelar#{token}` e "aguardando aprovação"); honeypot `website` fora da tela; aviso "não informe
dados de saúde detalhados"; link para `/privacidade`; `TurnstileWidget` só aqui; `idempotencyKey` por
conteúdo do formulário, reaproveitada em retry; `SLOT_UNAVAILABLE` recarrega os horários;
`BOOKING_NOT_ALLOWED` mostra a `message` da API; captcha renovado depois de erro.
`/privacidade`: **rascunho** marcado como "pendente de revisão", com controladora (CNPJ a preencher),
finalidade, base legal, dados coletados, retenção de 7 dias para pedidos não realizados e contato.
`next.config.ts`: `Referrer-Policy: no-referrer` em `/agendar` e `/cancelar`. `/` leva a `/agendar`.

- [ ] Vitest do widget (validação Zod, honeypot, retry com a mesma chave, 409 recarrega) e Playwright
  do fluxo completo com procedimento de exemplo, datas relativas por `clinic-time.ts`, largura de 375 px.
- [ ] Skill `frontend-design:frontend-design` para a direção visual do site público.

### Tarefa 8: Web — cancelar pelo link (W + P)

**CA:** 3.18, 3.19, 3.21, 3.28 (tela).

**Produz:** `/cancelar` estática + `CancelByLink` client: lê `location.hash`, `lookup`, mostra data,
hora, procedimento e botão só se `canCancel`; mensagens por estado (incluindo "cancelado por não ter
sido aprovado a tempo"); nada de telefone, e-mail ou observação; nenhum script de terceiros.

- [ ] Playwright: pedir → abrir o link → nada muda → cancelar → horário volta a aparecer; cabeçalho
  `Referrer-Policy`; Foco 5.

### Tarefa 9: Web — pedidos pendentes no painel (W + P)

**CA:** 3.7 (aviso e ação), 3.11, 3.12, 3.22, 3.27 (tela), 3.31.

**Produz:** contador no menu do `dashboard/layout`; `/dashboard/pedidos` (ordenados por início, prazo
"cancela automaticamente em 5h" / "pedido em cima da hora — expira às 08:00", seleção múltipla e
recusa em lote); `/dashboard/pedidos/[id]`; diálogos de aprovar (procedimento e duração em passos de
15) e recusar (justificativa e sugestão, com o aviso de que o horário sugerido não é reservado);
divergência de cadastro com "atualizar cadastro"; no detalhe da agenda, as ações de `PENDING`.

- [ ] Vitest do texto de prazo (com `now` fixo) e dos diálogos; Playwright: aprovar, recusar com
  sugestão, recusar em lote, atualizar cadastro. O prazo na tela usa `clinic-time.ts`.

### Tarefa 10: Fechamento da fatia

- [ ] Rastreabilidade (guia §4.3): só CA-2.4 e fatia 4 sem teste.
- [ ] Regressão completa (guia §4.8) e corridas 20× (CA-3.5, 3.17, 3.30, aprovar × job, confirm × job).
- [ ] Checklist de segurança guia §6 "Fatia 3", item a item com evidência.
- [ ] Revisar riscos parkeados: `40P01` teórico (contato/desfecho), `timeout` do `lockSchedule` no
  caminho público, throttle atrás do proxy real.
- [ ] Revisão final (Opus) com os 5 itens do Foco.
- [ ] Docs: arquitetura §5, §7.3 (CA-3.1..3.34), §2.5; guia §4.3 e §7; versão do `@nestjs/schedule` na ADR 023.
- [ ] Passeio manual com seed limpo (reset do banco de dev exige o OK do usuário) e aprovação do usuário.
- [ ] Para o portão de go-live, registrar: conferir `trust proxy` na hospedagem real (sem proxy, um
  `X-Forwarded-For` forjado burla os limites; com dois saltos, 5/h vira limite do site inteiro).
- [ ] Portão de go-live continua **fechado**.

## Cobertura CA → tarefa

3.1 T7 · 3.2 T3, T7 · 3.3 T3, T7 · 3.4–3.6 T3 · 3.7 T3, T4, T9 · 3.8–3.10 T3 · 3.11, 3.12 T4, T9 ·
3.13 T2, T6 · 3.14 T4 · 3.15, 3.16 T2, T6 · 3.17 T6 · 3.18, 3.19 T5, T8 · 3.20 T5 · 3.21 T5, T8 ·
3.22 T4, T9 · 3.23 T3, T7 · 3.24, 3.25 T3 · 3.26 T4 · 3.27 T4, T9 · 3.28 T5, T8 · 3.29, 3.30 T6 ·
3.31 T4, T9 · 3.32 T2, T6 · 3.33 T5 · 3.34 T2, T4

## Fora desta fatia

E-mails, lembrete e `?next=` no login (fatia 4); `COOKIE_DOMAIN`, hospedagem, chaves reais do
Turnstile e texto final de privacidade (portão de go-live); retenção de consultas realizadas (RN-71);
arrastar na agenda; redesenho da tela de login.

## Decisões do usuário (2026-12-04)

Regras da spec mantidas; aviso de privacidade: rascunho nosso para a cliente revisar; procedimentos:
exemplos até a lista real chegar.

## Escolhas deste plano que a spec não fixa (o usuário confirma ao aprovar)

1. Recusa em lote: sem justificativa nem sugestão, até 100 ids, resposta com os recusados e os pulados.
2. Resposta falsa do honeypot: mesmo formato do sucesso, com id e token aleatórios.
3. Falha do provedor de captcha = pedido recusado (`CAPTCHA_FAILED`).
4. `/` passa a levar o paciente direto para `/agendar`.
