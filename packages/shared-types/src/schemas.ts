import { z } from 'zod';
import {
  BLOCK_REASON_MAX,
  CAPTCHA_TOKEN_MAX,
  CONTROL_CHARS_EXCEPT_LINE_BREAKS_RE,
  CONTROL_CHARS_RE,
  EMAIL_MAX,
  ISO_INSTANT_RE,
  NAME_MAX,
  NAME_MIN,
  NOTES_MAX,
  PROCEDURE_DURATIONS,
  PROCEDURE_NAME_MAX,
} from './constants';

// Validação do formulário de procedimento (web). A API valida de novo na borda.
export const procedureFormSchema = z.object({
  name: z.string().trim().min(1).max(PROCEDURE_NAME_MAX),
  durationMinutes: z
    .number()
    .int()
    .refine((v) => (PROCEDURE_DURATIONS as readonly number[]).includes(v)),
});
export type ProcedureFormValues = z.infer<typeof procedureFormSchema>;

// Validação do formulário de bloqueio (web), discriminada por `kind`; a forma de entrada é a de
// CreateBlockRequest. A comparação fica num superRefine porque o zod 3 só aceita ZodObject puro
// dentro de discriminatedUnion.
const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const reasonSchema = z.string().max(BLOCK_REASON_MAX).optional();
const localDateSchema = z.string().regex(LOCAL_DATE_RE);
const instantSchema = z.string().refine((v) => !Number.isNaN(Date.parse(v)));

export const blockFormSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('FULL_DAYS'),
      fromDate: localDateSchema,
      toDate: localDateSchema,
      reason: reasonSchema,
    }),
    z.object({
      kind: z.literal('PERIOD'),
      startAt: instantSchema,
      endAt: instantSchema,
      reason: reasonSchema,
    }),
  ])
  .superRefine((v, ctx) => {
    // 'YYYY-MM-DD' ordena como texto; os instantes ISO UTC são comparados como números.
    if (v.kind === 'FULL_DAYS' && v.toDate < v.fromDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['toDate'],
        message: 'A data final não pode ser anterior à inicial.',
      });
    }
    if (v.kind === 'PERIOD' && Date.parse(v.endAt) <= Date.parse(v.startAt)) {
      ctx.addIssue({
        code: 'custom',
        path: ['endAt'],
        message: 'O horário de fim deve ser depois do início.',
      });
    }
  });
export type BlockFormValues = z.infer<typeof blockFormSchema>;

// Validação do formulário de marcação direta (web); a API valida de novo (telefone BR e
// controles são da borda/domínio). `idempotencyKey` é gerada pelo cliente a cada abertura do form.
export const createAppointmentFormSchema = z.object({
  idempotencyKey: z.string().uuid(),
  startAt: instantSchema,
  serviceId: z.string().uuid().optional(),
  durationMinutes: z.number().int().optional(),
  name: z.string().trim().min(NAME_MIN).max(NAME_MAX),
  phone: z.string().trim().min(1),
  email: z.string().email().max(EMAIL_MAX).nullish(),
  notes: z.string().max(NOTES_MAX).nullish(),
  notifyPatient: z.boolean(),
});
export type CreateAppointmentFormValues = z.infer<
  typeof createAppointmentFormSchema
>;

// Validação da edição de contato (web). Sem `phone` (RN-38). Cada campo omitido = não muda;
// `null` em e-mail/observação = remover. A API valida de novo.
export const editContactFormSchema = z.object({
  contactName: z.string().trim().min(NAME_MIN).max(NAME_MAX).optional(),
  contactEmail: z.string().trim().email().max(EMAIL_MAX).nullish(),
  notes: z.string().max(NOTES_MAX).nullish(),
});
export type EditContactFormValues = z.infer<typeof editContactFormSchema>;

// Validação do pedido público (web); a API valida de novo (telefone BR é só da borda/domínio).
// A tabela `fixtures/public-booking-examples.ts` roda contra este schema e contra o DTO.
export const publicBookingFormSchema = z.object({
  idempotencyKey: z.string().uuid(),
  startAt: instantSchema.refine((v) => ISO_INSTANT_RE.test(v)),
  serviceId: z.string().uuid().optional(),
  name: z
    .string()
    .trim()
    .min(NAME_MIN)
    .max(NAME_MAX)
    .refine((v) => !CONTROL_CHARS_RE.test(v)),
  phone: z.string().trim().min(1),
  email: z.string().trim().email().max(EMAIL_MAX),
  notes: z
    .string()
    .max(NOTES_MAX)
    .refine((v) => !CONTROL_CHARS_EXCEPT_LINE_BREAKS_RE.test(v))
    .optional(),
  captchaToken: z.string().max(CAPTCHA_TOKEN_MAX),
  website: z.string(), // honeypot: preenchido não é erro de formulário
});
export type PublicBookingFormValues = z.infer<typeof publicBookingFormSchema>;
