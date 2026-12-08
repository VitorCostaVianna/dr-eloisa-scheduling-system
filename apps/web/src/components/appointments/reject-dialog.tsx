'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import {
  REJECTION_MESSAGE_MAX,
  type AppointmentDto,
  type RejectRequest,
} from '@sistema-agendamento/shared-types';
import {
  clinicLocalToIso,
  formatClinicDate,
  formatTimeRange,
  localDateOf,
} from '@/lib/clinic-time';
import { PENDING_LABELS, PENDING_TEXTS } from '@/components/pending/pending-texts';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { isStaleStateError, sendAppointmentAction } from './appointment-actions';

export interface RejectDialogProps {
  appointment: AppointmentDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Recusado: recebe o agendamento devolvido pela API (o diálogo já fechou). */
  onDone: (updated: AppointmentDto) => void;
  /** Estado velho (`isStaleStateError`): quem hospeda mostra a mensagem e relê o detalhe. */
  onInvalidState: (message: string) => void;
  onSubmittingChange?: (submitting: boolean) => void;
}

/** RN-21: justificativa e sugestão opcionais; a sugestão não reserva o horário. */
export function RejectDialog({ open, ...props }: RejectDialogProps) {
  // Envio em voo: Esc, clique fora e "Voltar" não fecham (a resposta ficaria sem tela).
  const [submitting, setSubmitting] = useState(false);
  const { appointment } = props;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && submitting) return;
        props.onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{PENDING_LABELS.rejectDialog}</DialogTitle>
          <DialogDescription>
            {`${appointment.contactName}, ${formatClinicDate(localDateOf(appointment.startAt))}, ${formatTimeRange(appointment.startAt, appointment.endAt)}`}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <RejectForm
            {...props}
            onSubmittingChange={(value) => {
              setSubmitting(value);
              props.onSubmittingChange?.(value);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Instante ISO da sugestão; null se a data digitada não é válida (ex.: ano de 6 dígitos). */
function toSuggestion(date: string, time: string): string | null {
  try {
    return clinicLocalToIso(date, time.slice(0, 5));
  } catch {
    return null;
  }
}

function RejectForm({
  appointment,
  onOpenChange,
  onDone,
  onInvalidState,
  onSubmittingChange,
}: Omit<RejectDialogProps, 'open'>) {
  const uid = useId();
  const [message, setMessage] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setError(null);
    const suggestedStartAt = date && time ? toSuggestion(date, time) : null;
    if ((date || time) && !suggestedStartAt) {
      setError(PENDING_TEXTS.incompleteSuggestion);
      return;
    }
    const body: RejectRequest = {
      ...(message.trim() ? { rejectionMessage: message } : {}),
      ...(suggestedStartAt ? { suggestedStartAt } : {}),
    };
    inFlight.current = true;
    setSubmitting(true);
    onSubmittingChange?.(true);
    const result = await sendAppointmentAction(appointment.id, { kind: 'REJECT', body });
    inFlight.current = false;
    setSubmitting(false);
    onSubmittingChange?.(false);
    if (result.ok) {
      onOpenChange(false);
      onDone(result.appointment);
      return;
    }
    if (isStaleStateError(result.code)) {
      onOpenChange(false);
      onInvalidState(result.message);
      return;
    }
    setError(result.message);
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-message`}>{PENDING_LABELS.rejectionMessage}</Label>
        <Textarea
          id={`${uid}-message`}
          maxLength={REJECTION_MESSAGE_MAX}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-date`}>{PENDING_LABELS.suggestedDate}</Label>
          <Input
            id={`${uid}-date`}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-time`}>{PENDING_LABELS.suggestedTime}</Label>
          <Input
            id={`${uid}-time`}
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{PENDING_TEXTS.suggestionNotReserved}</p>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={submitting}
          onClick={() => onOpenChange(false)}
        >
          {PENDING_LABELS.back}
        </Button>
        <Button type="submit" variant="destructive" disabled={submitting}>
          {PENDING_LABELS.confirmReject}
        </Button>
      </DialogFooter>
    </form>
  );
}
