/** Resposta de `GET /ops/status` (arquitetura §11). Sem dado pessoal. */
export interface OpsStatusResponse {
  /** `Notification` em `FAILED`. */
  failedNotifications: number;
  /** `createdAt` (ISO) da `PENDING` mais antiga; `null` com a fila vazia. */
  oldestPendingAt: string | null;
  /** Último run concluído de cada job desde o boot (memória do processo). */
  jobs: { job: string; finishedAt: string }[];
}
