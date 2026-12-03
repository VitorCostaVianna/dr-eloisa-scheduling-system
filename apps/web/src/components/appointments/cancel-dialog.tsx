'use client';

import { useRef, useState } from 'react';
import type { AppointmentDto } from '@sistema-agendamento/shared-types';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { isStaleStateError, sendAppointmentAction } from './appointment-actions';

export interface CancelDialogProps {
  appointment: AppointmentDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Cancelado: recebe o agendamento devolvido pela API (o diálogo já fechou). */
  onDone: (updated: AppointmentDto) => void;
  /** 409 INVALID_STATE: quem hospeda mostra a mensagem, faz refresh e recarrega o detalhe. */
  onInvalidState: (message: string) => void;
  /** Envio em voo. */
  onSubmittingChange?: (submitting: boolean) => void;
}

/** Confirmação do cancelamento pela dentista, com "Avisar paciente" (RN-37). */
export function CancelDialog({
  appointment,
  open,
  onOpenChange,
  onDone,
  onInvalidState,
  onSubmittingChange,
}: CancelDialogProps) {
  const [notifyPatient, setNotifyPatient] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // `submitting` só desabilita no próximo render; o ref barra o 2º clique do mesmo tick.
  const inFlight = useRef(false);
  // Cada abertura começa do padrão: aviso marcado (RN-37) e sem erro da tentativa anterior.
  // O diálogo fica montado enquanto CANCEL vale, então o reset é no "abriu", não no mount.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setNotifyPatient(true);
      setError(null);
    }
  }
  // RN-37: sem e-mail não há a quem avisar.
  const hasEmail = appointment.contactEmail !== null && appointment.contactEmail !== '';

  function close() {
    // Envio em voo: a resposta ficaria sem tela.
    if (inFlight.current) return;
    setError(null);
    onOpenChange(false);
  }

  async function onConfirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setSubmitting(true);
    onSubmittingChange?.(true);
    const result = await sendAppointmentAction(appointment.id, {
      kind: 'CANCEL',
      body: { notifyPatient: hasEmail && notifyPatient },
    });
    inFlight.current = false;
    setSubmitting(false);
    onSubmittingChange?.(false);
    if (result.ok) {
      onOpenChange(false);
      onDone(result.appointment);
      return;
    }
    if (isStaleStateError(result.code)) {
      // A mensagem fica no detalhe, que é relido com o estado atual.
      onOpenChange(false);
      onInvalidState(result.message);
      return;
    }
    setError(result.message);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Cancelar agendamento?</DialogTitle>
          <DialogDescription>O horário fica livre na agenda.</DialogDescription>
        </DialogHeader>
        {/* RN-37: só aparece com e-mail; marcado por padrão, ela pode desmarcar. */}
        {hasEmail && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={notifyPatient} onCheckedChange={setNotifyPatient} />
            Avisar paciente por e-mail
          </label>
        )}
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
            onClick={close}
          >
            Voltar
          </Button>
          <Button type="button" variant="destructive" disabled={submitting} onClick={onConfirm}>
            Sim, cancelar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
