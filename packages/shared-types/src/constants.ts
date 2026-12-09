export const CLINIC_TIME_ZONE = 'America/Sao_Paulo';
export const PROCEDURE_DURATIONS = [30, 60, 90] as const; // RN-05
export const DEFAULT_DURATION_MINUTES = 30; // RN-04
export const GRID_STEP_MINUTES = 30; // RN-02
export const MANUAL_STEP_MINUTES = 15;
export const MANUAL_MAX_MINUTES = 480;
export const NAME_MIN = 2;
export const NAME_MAX = 100;
export const NOTES_MAX = 500;
export const REJECTION_MESSAGE_MAX = 500;
export const REJECT_BATCH_MAX = 100; // ids por recusa em lote
export const EMAIL_MAX = 254;
// Pedido público e link de cancelamento (fatia 3).
export const MAX_FUTURE_PENDING_PER_PHONE = 2; // RN-18
export const CANCELLATION_TOKEN_MAX = 256; // CA-3.20: o DTO não valida formato
export const CAPTCHA_TOKEN_MAX = 2048; // máximo documentado do token do Turnstile
// Formatos conferidos na borda da API e nos schemas Zod (arquitetura 2.6).
/** ISO 8601 com fuso explícito ('Z' ou ±HH:mm): sem fuso o instante seria ambíguo. */
export const ISO_INSTANT_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
/** Caracteres de controle (inclui quebra de linha e NUL): campos de linha única. */
export const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F]/;
/** Texto livre: \n e \r (CRLF) passam; os demais controles não. */
export const CONTROL_CHARS_EXCEPT_LINE_BREAKS_RE =
  /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
export const PROCEDURE_NAME_MAX = 100;
export const BLOCK_REASON_MAX = 200;
export const AVAILABILITY_MAX_DAYS = 31;
// Faixa de anos de GET /holidays e POST /holiday-overrides (fora dela o desbloqueio ficaria invisível).
export const HOLIDAY_YEAR_MIN = 2000;
export const HOLIDAY_YEAR_MAX = 2100;
// Janela máxima de GET /blocks (from..to, em dias).
export const BLOCKS_LIST_MAX_DAYS = 366;
// RN-43: máximo de agendamentos afetados por um bloqueio (acima disso, 422).
export const MAX_BLOCK_AFFECTED = 200;
