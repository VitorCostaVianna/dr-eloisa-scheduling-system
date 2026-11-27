'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  DEFAULT_DURATION_MINUTES,
  type AppointmentDto,
  type ConflictDto,
  type ProcedureDto,
  type RescheduleAppointmentRequest,
} from '@sistema-agendamento/shared-types';
import { formatClinicTime, localDateOf, minutesBetween } from '@/lib/clinic-time';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { isStaleStateError, sendAppointmentAction } from './appointment-actions';
import {
  INVALID_DURATION,
  isMisaligned,
  MISALIGNED_TIME,
  MISSING_DATE_TIME,
  ScheduleFields,
  SlotPreviewStatus,
  toDuration,
  toStartAt,
  useSlotPreview,
} from './appointment-form';

export interface RescheduleFormProps {
  appointment: AppointmentDto;
  /** Só procedimentos ativos. */
  procedures: ProcedureDto[];
  /** Remarcado: recebe o agendamento devolvido pela API (o form não fecha nada sozinho). */
  onDone: (updated: AppointmentDto) => void;
  /** "Voltar" para o detalhe. */
  onCancel: () => void;
  /** 409 INVALID_STATE: quem hospeda mostra a mensagem, faz refresh e recarrega o detalhe. */
  onInvalidState: (message: string) => void;
  /** Envio em voo (o diálogo não fecha com envio em voo). */
  onSubmittingChange?: (submitting: boolean) => void;
}

/**
 * Remarcação: os mesmos campos e a mesma prévia da marcação, com `excludeAppointmentId`
 * para o próprio agendamento não aparecer como conflito.
 */
export function RescheduleForm({
  appointment,
  procedures,
  onDone,
  onCancel,
  onInvalidState,
  onSubmittingChange,
}: RescheduleFormProps) {
  const [date, setDate] = useState(() => localDateOf(appointment.startAt));
  const [time, setTime] = useState(() => formatClinicTime(appointment.startAt));
  const [serviceId, setServiceId] = useState<string | null>(appointment.serviceId);
  const [duration, setDuration] = useState(() =>
    String(minutesBetween(appointment.startAt, appointment.endAt)),
  );
  const [notifyPatient, setNotifyPatient] = useState(true);
  // Conflitos do 409 APPOINTMENT_OVERLAP; valem até o próximo campo alterado.
  const [submitConflicts, setSubmitConflicts] = useState<ConflictDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // RN-37: sem e-mail não há a quem avisar.
  const hasEmail = appointment.contactEmail !== null && appointment.contactEmail !== '';
  const startAt = toStartAt(date, time);
  const durationMinutes = toDuration(duration);
  const preview = useSlotPreview(startAt, durationMinutes, appointment.id);
  const conflicts = submitConflicts ?? preview.conflicts;

  function edit(set: (value: string) => void) {
    return (value: string) => {
      set(value);
      setSubmitConflicts(null);
      setError(null);
    };
  }

  function onProcedureChange(value: string | null) {
    setServiceId(value);
    const procedure = procedures.find((p) => p.id === value);
    setDuration(String(procedure?.durationMinutes ?? DEFAULT_DURATION_MINUTES));
    setSubmitConflicts(null);
    setError(null);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || preview.checking) return;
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
    const body: RescheduleAppointmentRequest = {
      startAt,
      durationMinutes,
      // Omitido = mantém o procedimento; só vai quando ela trocou (null = sem procedimento).
      ...(serviceId !== appointment.serviceId ? { serviceId } : {}),
      notifyPatient: hasEmail && notifyPatient,
    };
    inFlight.current = true;
    setSubmitting(true);
    onSubmittingChange?.(true);
    const result = await sendAppointmentAction(appointment.id, { kind: 'RESCHEDULE', body });
    inFlight.current = false;
    if (!mounted.current) return;
    setSubmitting(false);
    onSubmittingChange?.(false);
    if (result.ok) {
      onDone(result.appointment);
      return;
    }
    if (isStaleStateError(result.code)) {
      onInvalidState(result.message);
      return;
    }
    if (result.code === 'APPOINTMENT_OVERLAP') setSubmitConflicts(result.conflicts ?? []);
    setError(result.message);
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      aria-label="Remarcar agendamento"
      className="flex flex-col gap-4"
    >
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
      {/* RN-37: só aparece com e-mail; marcado por padrão, ela pode desmarcar. */}
      {hasEmail && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={notifyPatient} onCheckedChange={setNotifyPatient} />
          Avisar paciente por e-mail
        </label>
      )}
      <SlotPreviewStatus
        checking={preview.checking}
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
        <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>
          Voltar
        </Button>
        <Button
          type="submit"
          disabled={submitting || preview.checking || conflicts.length > 0}
        >
          Salvar
        </Button>
      </div>
    </form>
  );
}
