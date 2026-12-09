'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import {
  MANUAL_MAX_MINUTES,
  MANUAL_STEP_MINUTES,
  type AppointmentDto,
  type ApproveRequest,
  type ConflictDto,
  type ProcedureDto,
} from '@sistema-agendamento/shared-types';
import { formatClinicDate, formatTimeRange, localDateOf, minutesBetween } from '@/lib/clinic-time';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { isStaleStateError, sendAppointmentAction } from './appointment-actions';
import { INVALID_DURATION, toDuration } from './appointment-form';
import { ConflictList } from './conflict-list';

export interface ApproveDialogProps {
  appointment: AppointmentDto;
  /** Só procedimentos ativos. */
  procedures: ProcedureDto[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Aprovado: recebe o agendamento devolvido pela API (o diálogo já fechou). */
  onDone: (updated: AppointmentDto) => void;
  /** Estado velho (`isStaleStateError`): quem hospeda mostra a mensagem e relê o detalhe. */
  onInvalidState: (message: string) => void;
  onSubmittingChange?: (submitting: boolean) => void;
}

/** RN-20: escolher procedimento e duração (passos de 15) e confirmar; o início não muda. */
export function ApproveDialog({ open, ...props }: ApproveDialogProps) {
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
          <DialogTitle>{PENDING_LABELS.approveDialog}</DialogTitle>
          <DialogDescription>
            {`${appointment.contactName}, ${formatClinicDate(localDateOf(appointment.startAt))}, ${formatTimeRange(appointment.startAt, appointment.endAt)}`}
          </DialogDescription>
        </DialogHeader>
        {/* Montado só aberto: cada abertura começa do pedido, sem o erro anterior. */}
        {open && (
          <ApproveForm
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

function ApproveForm({
  appointment,
  procedures,
  onOpenChange,
  onDone,
  onInvalidState,
  onSubmittingChange,
}: Omit<ApproveDialogProps, 'open'>) {
  const uid = useId();
  const currentDuration = minutesBetween(appointment.startAt, appointment.endAt);
  const [serviceId, setServiceId] = useState<string | null>(appointment.serviceId);
  const [duration, setDuration] = useState(String(currentDuration));
  const [conflicts, setConflicts] = useState<ConflictDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);

  const items: { value: string | null; label: string }[] = procedures.map((p) => ({
    value: p.id,
    label: `${p.name} (${p.durationMinutes} min)`,
  }));
  // A API não remove o procedimento de um pedido: "Sem procedimento" só se ele veio sem. O
  // desativado depois do pedido continua visível, porque mantê-lo é permitido.
  if (appointment.serviceId === null) {
    items.unshift({ value: null, label: PENDING_TEXTS.noProcedure });
  } else if (!procedures.some((p) => p.id === appointment.serviceId)) {
    items.unshift({
      value: appointment.serviceId,
      label: appointment.procedureName ?? PENDING_TEXTS.noProcedure,
    });
  }

  function clearErrors() {
    setConflicts([]);
    setError(null);
  }

  function onProcedureChange(value: string | null) {
    setServiceId(value);
    const procedure = procedures.find((p) => p.id === value);
    const changed = value !== appointment.serviceId;
    setDuration(String(changed && procedure ? procedure.durationMinutes : currentDuration));
    clearErrors();
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    clearErrors();
    const durationMinutes = toDuration(duration);
    if (!durationMinutes) {
      setError(INVALID_DURATION);
      return;
    }
    const body: ApproveRequest = {
      ...(serviceId !== null && serviceId !== appointment.serviceId ? { serviceId } : {}),
      durationMinutes,
    };
    inFlight.current = true;
    setSubmitting(true);
    onSubmittingChange?.(true);
    const result = await sendAppointmentAction(appointment.id, { kind: 'APPROVE', body });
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
    setConflicts(result.conflicts ?? []);
    setError(result.message);
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1.5">
          <Label id={`${uid}-procedure`}>{PENDING_LABELS.procedure}</Label>
          <Select items={items} value={serviceId} onValueChange={onProcedureChange}>
            <SelectTrigger aria-labelledby={`${uid}-procedure`} className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {items.map((item) => (
                <SelectItem key={item.value ?? 'none'} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-duration`}>{PENDING_LABELS.duration}</Label>
          <Input
            id={`${uid}-duration`}
            type="number"
            min={MANUAL_STEP_MINUTES}
            max={MANUAL_MAX_MINUTES}
            step={MANUAL_STEP_MINUTES}
            value={duration}
            onChange={(e) => {
              setDuration(e.target.value);
              clearErrors();
            }}
            className="w-28"
          />
        </div>
      </div>
      <div aria-live="polite" className="flex flex-col gap-2">
        <ConflictList conflicts={conflicts} />
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={submitting}
          onClick={() => onOpenChange(false)}
        >
          {PENDING_LABELS.back}
        </Button>
        <Button type="submit" disabled={submitting}>
          {PENDING_LABELS.confirmApprove}
        </Button>
      </DialogFooter>
    </form>
  );
}
