'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  DEFAULT_DURATION_MINUTES,
  publicBookingFormSchema,
  type PublicBookingRequest,
  type PublicBookingResponse,
  type PublicProcedureDto,
} from '@sistema-agendamento/shared-types';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DEFAULT_ERROR_MESSAGE, messageFor, readApiError } from '@/lib/api-errors';
import { localDateOf } from '@/lib/clinic-time';
import { publicFetch } from '@/lib/public-fetch';
import { BookingSuccess } from './booking-success';
import { BOOKING_FIELDS, BOOKING_LABELS, BOOKING_TEXTS, type BookingField } from './booking-texts';
import { ContactFields, type ContactValues, type FieldErrors } from './contact-fields';
import { ProcedurePicker, SECTION_TITLE, SlotPicker } from './slot-picker';
import { SlotSummary } from './slot-summary';
import { TurnstileWidget } from './turnstile-widget';
import { useAvailability } from './use-availability';

export { BOOKING_FIELD_MESSAGES, BOOKING_LABELS, BOOKING_TEXTS } from './booking-texts';

// A chave e o captcha são do envio, não do conteúdo: ficam fora da validação dos campos.
const contentSchema = publicBookingFormSchema.omit({ idempotencyKey: true, captchaToken: true });

const EMPTY_VALUES: ContactValues = { name: '', phone: '', email: '', notes: '' };

/** `details.fields` de um 400 da API, só com os campos que esta tela tem. */
async function rejectedFields(res: Response): Promise<BookingField[]> {
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { details?: { fields?: unknown } } | null;
  const fields = body?.details?.fields;
  return Array.isArray(fields) ? BOOKING_FIELDS.filter((f) => fields.includes(f)) : [];
}

export interface BookingWidgetProps {
  /** Procedimentos ativos, lidos pelo Server Component (GET /public/procedures). */
  procedures: PublicProcedureDto[];
}

export function BookingWidget({ procedures }: BookingWidgetProps) {
  const router = useRouter();
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [date, setDate] = useState<string | null>(null);
  const [startAt, setStartAt] = useState<string | null>(null);
  const [values, setValues] = useState(EMPTY_VALUES);
  const [website, setWebsite] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaPending, setCaptchaPending] = useState(false);
  const [resetSignal, setResetSignal] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  /** Erro do envio, mostrado junto do botão. */
  const [failure, setFailure] = useState<string | null>(null);
  /** Aviso que desfaz a escolha do horário, mostrado junto dos horários. */
  const [notice, setNotice] = useState<string | null>(null);
  const [booking, setBooking] = useState<PublicBookingResponse | null>(null);
  const inFlight = useRef(false);
  // RN-17: uma chave por conteúdo enviado; repetir o mesmo conteúdo repete a chave.
  const keys = useRef(new Map<string, string>());
  const formRef = useRef<HTMLFormElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const availability = useAvailability(serviceId, reload);

  // O aviso fica acima do formulário que acabou de sumir: o foco leva a tela até ele.
  useEffect(() => noticeRef.current?.focus(), [notice]);

  /** Sem horário escolhido o formulário (e o widget do captcha) sai da tela. */
  function clearSlot() {
    setStartAt(null);
    setCaptcha(null);
    setCaptchaPending(false);
    setFailure(null);
  }

  function changeProcedure(next: string | null) {
    setServiceId(next);
    setNotice(null);
    clearSlot();
  }

  function dropInactiveProcedure() {
    changeProcedure(null);
    router.refresh();
  }

  function markInvalid(fields: BookingField[]) {
    setErrors(Object.fromEntries(fields.map((f) => [f, true])));
    formRef.current?.querySelector<HTMLElement>(`[name="${fields[0]}"]`)?.focus();
  }

  async function handleRejection(res: Response) {
    if (res.status === 429) return setFailure(BOOKING_TEXTS.tooManyRequests);
    const fields = res.status === 400 ? await rejectedFields(res) : [];
    if (fields.length > 0) return markInvalid(fields);
    const { code, message } = await readApiError(res);
    if (code === 'SLOT_UNAVAILABLE') {
      clearSlot();
      setNotice(message);
      setReload((n) => n + 1);
    } else if (code === 'PROCEDURE_INACTIVE') {
      dropInactiveProcedure();
      setNotice(messageFor(code));
    } else {
      setFailure(message);
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // O token do captcha é de uso único: nada de envio duplo (nem por Enter).
    if (inFlight.current || !startAt) return;
    setFailure(null);
    setCaptchaPending(false);

    const parsed = contentSchema.safeParse({
      startAt,
      serviceId: serviceId ?? undefined,
      ...values,
      notes: values.notes.trim() === '' ? undefined : values.notes,
      website,
    });
    if (!parsed.success) {
      const invalid = parsed.error.issues.map((issue) => issue.path[0]);
      const fields = BOOKING_FIELDS.filter((f) => invalid.includes(f));
      if (fields.length > 0) markInvalid(fields);
      else setFailure(DEFAULT_ERROR_MESSAGE);
      return;
    }
    setErrors({});
    if (!captcha) {
      setCaptchaPending(true);
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    setCaptcha(null);
    try {
      const fingerprint = JSON.stringify({ ...parsed.data, website: undefined });
      const idempotencyKey = keys.current.get(fingerprint) ?? crypto.randomUUID();
      keys.current.set(fingerprint, idempotencyKey);
      const body: PublicBookingRequest = { ...parsed.data, idempotencyKey, captchaToken: captcha };
      const res = await publicFetch('/public/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        setBooking((await res.json()) as PublicBookingResponse);
        return;
      }
      await handleRejection(res);
    } catch {
      setFailure(DEFAULT_ERROR_MESSAGE);
    }
    // Depois de qualquer erro, outro token.
    setCaptcha(null);
    setResetSignal((n) => n + 1);
    inFlight.current = false;
    setSubmitting(false);
  }

  if (booking) return <BookingSuccess booking={booking} />;

  const procedure = procedures.find((p) => p.id === serviceId);
  const detail = procedure
    ? `${procedure.name}, ${procedure.durationMinutes} minutos`
    : `${BOOKING_LABELS.noProcedure}, ${DEFAULT_DURATION_MINUTES} minutos`;

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <ProcedurePicker
        procedures={procedures}
        value={serviceId}
        disabled={submitting}
        onChange={changeProcedure}
      />

      <section className="flex min-w-0 flex-col gap-3">
        <h2 className={SECTION_TITLE}>Dia e horário</h2>
        {notice && (
          <div ref={noticeRef} tabIndex={-1} className="scroll-mt-4 outline-none">
            <Alert variant="destructive">
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          </div>
        )}
        <SlotPicker
          availability={availability}
          selectedDate={date}
          selectedStart={startAt}
          disabled={submitting}
          onDate={(next) => {
            setDate(next);
            // Trocar de dia não pode deixar escolhido um horário que saiu da tela.
            if (startAt && localDateOf(startAt) !== next) clearSlot();
          }}
          onStart={(next) => {
            setStartAt(next);
            setNotice(null);
          }}
          onRetry={() => {
            if (availability.status === 'error' && availability.code === 'PROCEDURE_INACTIVE') {
              dropInactiveProcedure();
            } else {
              setReload((n) => n + 1);
            }
          }}
        />
      </section>

      {startAt && (
        <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
          <h2 className={SECTION_TITLE}>Seus dados</h2>
          <ContactFields
            values={values}
            errors={errors}
            onChange={(field, value) => {
              setValues((current) => ({ ...current, [field]: value }));
              setErrors((current) => ({ ...current, [field]: false }));
            }}
          />
          {/* Honeypot (CA-3.23): fora da tela, do teclado, do leitor de tela e do preenchimento
              automático (inclusive gerenciadores de senha). Quem preenche é robô. */}
          <div aria-hidden="true" className="absolute top-0 -left-[9999px] size-px overflow-hidden">
            <input
              type="text"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
            />
          </div>

          <SlotSummary startAt={startAt} detail={detail} />
          <TurnstileWidget
            resetSignal={resetSignal}
            onToken={(token) => {
              setCaptcha(token);
              setCaptchaPending(false);
            }}
            onExpire={() => setCaptcha(null)}
          />
          {captchaPending && (
            <p role="status" className="text-sm font-medium">
              {BOOKING_TEXTS.captchaPending}
            </p>
          )}
          {failure && (
            <Alert variant="destructive">
              <AlertDescription>{failure}</AlertDescription>
            </Alert>
          )}
          <Button type="submit" disabled={submitting} className="h-13 rounded-xl text-base">
            {submitting ? BOOKING_LABELS.submitting : BOOKING_LABELS.submit}
          </Button>
          <p className="text-sm text-muted-foreground">
            Seus dados são usados no agendamento.{' '}
            {/* Nova aba: não perde o que foi digitado nem leva o script do captcha junto. */}
            <a href="/privacidade" target="_blank" rel="noopener" className="underline underline-offset-4">
              {BOOKING_LABELS.privacyLink}
            </a>{' '}
            (abre em nova aba).
          </p>
        </form>
      )}
    </div>
  );
}
