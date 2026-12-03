'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  createAppointmentFormSchema,
  DEFAULT_DURATION_MINUTES,
  EMAIL_MAX,
  MANUAL_MAX_MINUTES,
  MANUAL_STEP_MINUTES,
  NAME_MAX,
  NOTES_MAX,
  type AppointmentPreviewRequest,
  type AppointmentPreviewResponse,
  type ConflictDto,
  type PatientSummaryDto,
  type ProcedureDto,
  type SlotWarningDto,
} from '@sistema-agendamento/shared-types';
import { apiFetch } from '@/lib/api-client';
import { DEFAULT_ERROR_MESSAGE, messageFor, parseErrorCode } from '@/lib/api-errors';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ConflictList } from './conflict-list';
import { PatientLookupField } from './patient-lookup-field';
import { SlotWarnings } from './slot-warnings';

export interface AppointmentFormProps {
  /** Só procedimentos ativos (a página filtra). */
  procedures: ProcedureDto[];
  /** 'YYYY-MM-DD' no fuso da clínica (clique na grade). */
  initialDate?: string;
  /** 'HH:mm' no fuso da clínica, múltiplo de 15 min. */
  initialTime?: string;
  /** Chamado após criar (o form faz router.refresh()); o diálogo fecha. */
  onDone?: () => void;
  onCancel?: () => void;
  /** Avisado quando o envio entra/sai de voo (o diálogo não fecha com envio em voo). */
  onSubmittingChange?: (submitting: boolean) => void;
}

const NO_PROCEDURE_LABEL = 'Sem procedimento';
const PREVIEW_DEBOUNCE_MS = 300;
export const MISSING_DATE_TIME = 'Informe a data e a hora.';
export const MISALIGNED_TIME = `A hora deve ser em intervalos de ${MANUAL_STEP_MINUTES} minutos (ex.: 10:00, 10:15).`;
const CHECKING = 'Verificando horário…';
const PREVIEW_FAILED = 'Não foi possível verificar o horário; a agenda confere ao salvar.';
export const INVALID_DURATION = `A duração deve ser um múltiplo de ${MANUAL_STEP_MINUTES} minutos, até ${MANUAL_MAX_MINUTES}.`;
export const INVALID_FORM = 'Alguns dados estão inválidos. Confira os campos e tente de novo.';
export const FIELD_MESSAGES: Record<string, string> = {
  name: 'Informe o nome do paciente (2 a 100 caracteres).',
  phone: 'Informe o telefone.',
  email: 'E-mail inválido.',
  notes: 'A observação está longa demais.',
};

/** 'HH:mm' cujo minuto não cai no passo de 15 (o `step` do input não impede digitar 10:07). */
export function isMisaligned(time: string): boolean {
  const minute = Number(time.slice(3, 5));
  return time.length >= 5 && Number.isInteger(minute) && minute % MANUAL_STEP_MINUTES !== 0;
}

/** Instante ISO UTC de data + hora locais; null enquanto incompletos, inválidos ou fora do passo. */
export function toStartAt(date: string, time: string): string | null {
  if (!date || !time || isMisaligned(time)) return null;
  try {
    return clinicLocalToIso(date, time.slice(0, 5));
  } catch {
    return null;
  }
}

/** Duração digitada, se for múltiplo de 15 entre 15 e 480 (a API revalida: 422 INVALID_DURATION). */
export function toDuration(value: string): number | null {
  const n = Number(value);
  const ok =
    value.trim() !== '' &&
    Number.isInteger(n) &&
    n >= MANUAL_STEP_MINUTES &&
    n <= MANUAL_MAX_MINUTES &&
    n % MANUAL_STEP_MINUTES === 0;
  return ok ? n : null;
}

export interface SlotPreview {
  /** A prévia do intervalo atual ainda não chegou (debounce ou requisição em voo). */
  checking: boolean;
  /** A prévia do intervalo atual falhou: aviso não bloqueante. */
  failed: boolean;
  warnings: SlotWarningDto[];
  conflicts: ConflictDto[];
}

/**
 * Prévia (RN-33/RN-34) com debounce: só a do intervalo atual vale. Compartilhada pela marcação
 * e pela remarcação; na remarcação, `excludeAppointmentId` tira o próprio agendamento dos
 * conflitos.
 */
export function useSlotPreview(
  startAt: string | null,
  durationMinutes: number | null,
  excludeAppointmentId?: string,
): SlotPreview {
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const previewKey = startAt && durationMinutes ? `${startAt}|${durationMinutes}` : null;

  useEffect(() => {
    if (!startAt || !durationMinutes) return;
    const key = `${startAt}|${durationMinutes}`;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        // Na remarcação, o próprio agendamento não conta como conflito.
        const body: AppointmentPreviewRequest = {
          startAt,
          durationMinutes,
          ...(excludeAppointmentId ? { excludeAppointmentId } : {}),
        };
        const res = await apiFetch('/appointments/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (cancelled) return;
        if (!res.ok) {
          setPreview({ key, failed: true, warnings: [], conflicts: [] });
          return;
        }
        const data = (await res.json()) as AppointmentPreviewResponse;
        if (!cancelled) {
          setPreview({ key, failed: false, warnings: data.warnings, conflicts: data.conflicts });
        }
      } catch {
        // A prévia só avisa: sem ela, o envio continua validado pela API.
        if (!cancelled) setPreview({ key, failed: true, warnings: [], conflicts: [] });
      }
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [startAt, durationMinutes, excludeAppointmentId]);

  const current = preview && preview.key === previewKey ? preview : null;
  return {
    // CA-2.5: o aviso tem de aparecer antes de salvar; enquanto a prévia do intervalo atual não
    // chega (debounce ou requisição em voo), não há envio.
    checking: previewKey !== null && current === null,
    failed: current?.failed ?? false,
    warnings: current?.warnings ?? [],
    conflicts: current?.conflicts ?? [],
  };
}

export interface ScheduleFieldsProps {
  /** Só procedimentos ativos. */
  procedures: ProcedureDto[];
  date: string;
  time: string;
  serviceId: string | null;
  duration: string;
  onDateChange: (value: string) => void;
  onTimeChange: (value: string) => void;
  /** Troca de procedimento; quem usa decide a duração. */
  onServiceChange: (value: string | null) => void;
  onDurationChange: (value: string) => void;
}

/** Data, hora, procedimento e duração: os mesmos campos na marcação e na remarcação. */
export function ScheduleFields({
  procedures,
  date,
  time,
  serviceId,
  duration,
  onDateChange,
  onTimeChange,
  onServiceChange,
  onDurationChange,
}: ScheduleFieldsProps) {
  const uid = useId();
  const id = (suffix: string) => `${uid}-${suffix}`;
  const procedureItems = [
    { value: null, label: NO_PROCEDURE_LABEL },
    ...procedures.map((p) => ({ value: p.id, label: `${p.name} (${p.durationMinutes} min)` })),
  ];
  return (
    <>
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id('date')}>Data</Label>
          <Input
            id={id('date')}
            type="date"
            value={date}
            onChange={(e) => onDateChange(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id('time')}>Hora</Label>
          <Input
            id={id('time')}
            type="time"
            step={MANUAL_STEP_MINUTES * 60}
            value={time}
            onChange={(e) => onTimeChange(e.target.value)}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1.5">
          <Label id={id('procedure')}>Procedimento</Label>
          <Select items={procedureItems} value={serviceId} onValueChange={onServiceChange}>
            <SelectTrigger aria-labelledby={id('procedure')} className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {procedureItems.map((item) => (
                <SelectItem key={item.value ?? 'none'} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id('duration')}>Duração (minutos)</Label>
          <Input
            id={id('duration')}
            type="number"
            min={MANUAL_STEP_MINUTES}
            max={MANUAL_MAX_MINUTES}
            step={MANUAL_STEP_MINUTES}
            value={duration}
            onChange={(e) => onDurationChange(e.target.value)}
            className="w-28"
          />
        </div>
      </div>
    </>
  );
}

export interface SlotPreviewStatusProps {
  checking: boolean;
  failed: boolean;
  warnings: SlotWarningDto[];
  conflicts: ConflictDto[];
}

/** Região viva sempre montada: conteúdo que chega depois (prévia, 409) é anunciado. */
export function SlotPreviewStatus({ checking, failed, warnings, conflicts }: SlotPreviewStatusProps) {
  return (
    <div aria-live="polite" className="flex flex-col gap-1">
      {checking && <p className="text-sm text-muted-foreground">{CHECKING}</p>}
      {failed && <p className="text-sm text-amber-800">{PREVIEW_FAILED}</p>}
      <SlotWarnings warnings={warnings} />
      <ConflictList conflicts={conflicts} />
    </div>
  );
}

interface PreviewState {
  /** Para qual `startAt|duração` a prévia foi pedida: resposta de outro intervalo não vale. */
  key: string;
  /** A prévia falhou (rede, 5xx): aviso não bloqueante; a API valida de novo ao salvar. */
  failed: boolean;
  warnings: SlotWarningDto[];
  conflicts: ConflictDto[];
}

const newIdempotencyKey = () => crypto.randomUUID();

interface AutoField {
  value: string;
  auto: boolean;
}
const EMPTY_FIELD: AutoField = { value: '', auto: false };
const typed = (value: string): AutoField => ({ value, auto: false });
/** Desfaz o preenchimento do lookup ainda não editado. */
const dropAuto = (f: AutoField): AutoField => (f.auto ? EMPTY_FIELD : f);

export function AppointmentForm({
  procedures,
  initialDate,
  initialTime,
  onDone,
  onCancel,
  onSubmittingChange,
}: AppointmentFormProps) {
  const router = useRouter();
  const uid = useId();
  const id = (suffix: string) => `${uid}-${suffix}`;
  const [date, setDate] = useState(initialDate ?? '');
  const [time, setTime] = useState(initialTime ?? '');
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [duration, setDuration] = useState<string>(String(DEFAULT_DURATION_MINUTES));
  const [phone, setPhone] = useState('');
  // `auto`: valor posto pelo lookup e não editado depois; some se o telefone mudar.
  const [nameField, setNameField] = useState<AutoField>(EMPTY_FIELD);
  const [emailField, setEmailField] = useState<AutoField>(EMPTY_FIELD);
  const name = nameField.value;
  const email = emailField.value;
  const [notes, setNotes] = useState('');
  const [notifyPatient, setNotifyPatient] = useState(true);
  // RN-17: chave nova ao abrir e a cada alteração de campo; reenviar sem mudar nada repete a
  // chave, e a API devolve a mesma resposta em vez de criar outro agendamento (CA-2.16).
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  // Conflitos do 409 APPOINTMENT_OVERLAP; valem até o próximo campo alterado.
  const [submitConflicts, setSubmitConflicts] = useState<ConflictDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // `submitting` só desabilita no próximo render; o ref barra o 2º clique do mesmo tick.
  const inFlight = useRef(false);
  // Resposta de um envio cujo form já desmontou não pode agir sobre o diálogo seguinte.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const startAt = toStartAt(date, time);
  const durationMinutes = toDuration(duration);
  const hasEmail = email.trim() !== '';

  const preview = useSlotPreview(startAt, durationMinutes);
  const checking = preview.checking;
  const conflicts = submitConflicts ?? preview.conflicts;

  /** Toda alteração de campo gera chave nova e descarta os conflitos do último envio. */
  function changed() {
    setIdempotencyKey(newIdempotencyKey());
    setSubmitConflicts(null);
    setError(null);
  }

  function edit(set: (value: string) => void) {
    return (value: string) => {
      set(value);
      changed();
    };
  }

  function onProcedureChange(value: string | null) {
    setServiceId(value);
    const procedure = procedures.find((p) => p.id === value);
    setDuration(String(procedure?.durationMinutes ?? DEFAULT_DURATION_MINUTES));
    changed();
  }

  function onPatientFound(patient: PatientSummaryDto) {
    // Só completa o que está vazio: o que ela já digitou prevalece.
    setNameField((f) => (f.value.trim() ? f : { value: patient.name, auto: true }));
    setEmailField((f) =>
      f.value.trim() || !patient.email ? f : { value: patient.email, auto: true },
    );
    changed();
  }

  function onPhoneChange(value: string) {
    // O que veio do lookup era de outro telefone: sem isso, B seria marcada com o e-mail de A.
    setPhone(value);
    setNameField(dropAuto);
    setEmailField(dropAuto);
    changed();
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || checking) return;
    setError(null);
    if (date && isMisaligned(time)) {
      setError(MISALIGNED_TIME);
      return;
    }
    if (!startAt) {
      setError(MISSING_DATE_TIME);
      return;
    }
    if (!durationMinutes) {
      setError(INVALID_DURATION);
      return;
    }
    const parsed = createAppointmentFormSchema.safeParse({
      idempotencyKey,
      startAt,
      ...(serviceId ? { serviceId } : {}),
      durationMinutes,
      name: name.trim(),
      phone: phone.trim(),
      // Vazio nunca vai como '': omitido = sem e-mail/observação.
      ...(hasEmail ? { email: email.trim() } : {}),
      ...(notes.trim() ? { notes } : {}),
      // RN-37: sem e-mail não há a quem avisar.
      notifyPatient: hasEmail && notifyPatient,
    });
    if (!parsed.success) {
      const field = String(parsed.error.issues[0]?.path[0] ?? '');
      setError(FIELD_MESSAGES[field] ?? INVALID_FORM);
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    onSubmittingChange?.(true);
    try {
      const res = await apiFetch('/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.data),
      });
      if (!mounted.current) return;
      if (res.ok) {
        onDone?.();
        router.refresh();
        return;
      }
      const body: unknown = await res.json().catch(() => undefined);
      const code = parseErrorCode(body);
      if (code === 'APPOINTMENT_OVERLAP') {
        const list = (body as { details?: { conflicts?: unknown } }).details?.conflicts;
        setSubmitConflicts(Array.isArray(list) ? (list as ConflictDto[]) : []);
      }
      setError(messageFor(code));
    } catch {
      setError(DEFAULT_ERROR_MESSAGE);
    } finally {
      inFlight.current = false;
      if (mounted.current) {
        setSubmitting(false);
        onSubmittingChange?.(false);
      }
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <ScheduleFields
        procedures={procedures}
        date={date}
        time={time}
        serviceId={serviceId}
        duration={duration}
        onDateChange={edit(setDate)}
        onTimeChange={edit(setTime)}
        onServiceChange={onProcedureChange}
        onDurationChange={edit(setDuration)}
      />
      <PatientLookupField
        value={phone}
        onChange={onPhoneChange}
        onPatientFound={onPatientFound}
      />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id('name')}>Nome</Label>
        <Input
          id={id('name')}
          autoComplete="off"
          maxLength={NAME_MAX}
          value={name}
          onChange={(e) => edit((v) => setNameField(typed(v)))(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id('email')}>E-mail</Label>
        <Input
          id={id('email')}
          type="email"
          autoComplete="off"
          maxLength={EMAIL_MAX}
          value={email}
          onChange={(e) => edit((v) => setEmailField(typed(v)))(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id('notes')}>Observação</Label>
        <Textarea
          id={id('notes')}
          maxLength={NOTES_MAX}
          value={notes}
          onChange={(e) => edit(setNotes)(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Não informe dados de saúde detalhados.
        </p>
      </div>
      {/* RN-37: só aparece com e-mail; marcado por padrão, ela pode desmarcar. */}
      {hasEmail && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={notifyPatient}
            onCheckedChange={(checked) => {
              setNotifyPatient(checked);
              changed();
            }}
          />
          Avisar paciente por e-mail
        </label>
      )}
      <SlotPreviewStatus
        checking={checking}
        failed={preview.failed}
        warnings={preview.warnings}
        conflicts={conflicts}
      />
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>
            Cancelar
          </Button>
        )}
        <Button type="submit" disabled={submitting || checking || conflicts.length > 0}>
          Salvar
        </Button>
      </div>
    </form>
  );
}
