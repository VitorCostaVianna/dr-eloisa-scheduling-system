'use client';

import { useEffect, useRef, useState } from 'react';
import type { AppointmentDto } from '@sistema-agendamento/shared-types';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { isStaleStateError, sendAppointmentAction } from './appointment-actions';

export type OutcomeKind = 'COMPLETE' | 'NO_SHOW';

export const OUTCOME_LABEL: Record<OutcomeKind, string> = {
  COMPLETE: 'Concluído',
  NO_SHOW: 'Faltou',
};

export interface OutcomeActionsProps {
  appointment: AppointmentDto;
  /** Quais desfechos oferecer; vem de `allowedActions` (a tela não calcula tempo). */
  outcomes: OutcomeKind[];
  /** Registrado: recebe o agendamento devolvido pela API. */
  onDone: (updated: AppointmentDto) => void;
  /** 409 INVALID_STATE: quem hospeda mostra a mensagem, faz refresh e recarrega o detalhe. */
  onInvalidState: (message: string) => void;
  /** Envio em voo. */
  onSubmittingChange?: (submitting: boolean) => void;
  /** Detalhe sendo relido depois de um 409: as ações mostradas podem não valer mais. */
  disabled?: boolean;
}

/** Concluído / Faltou: um clique cada, com confirmação. */
export function OutcomeActions({
  appointment,
  outcomes,
  onDone,
  onInvalidState,
  onSubmittingChange,
  disabled = false,
}: OutcomeActionsProps) {
  // Desfecho aguardando o "Confirmar"; null = só os botões.
  const [pending, setPending] = useState<OutcomeKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // `submitting` só desabilita no próximo render; o ref barra o 2º clique do mesmo tick.
  const inFlight = useRef(false);
  // O botão focado desmonta na troca botões ↔ confirmação: o foco vai para o equivalente novo.
  const focusAfterSwap = useRef<'confirm' | OutcomeKind | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const outcomeRefs = useRef<Partial<Record<OutcomeKind, HTMLButtonElement | null>>>({});

  useEffect(() => {
    const target = focusAfterSwap.current;
    focusAfterSwap.current = null;
    if (target === 'confirm') confirmRef.current?.focus();
    else if (target) outcomeRefs.current[target]?.focus();
  }, [pending]);

  if (outcomes.length === 0) return null;

  function choose(kind: OutcomeKind) {
    setError(null);
    focusAfterSwap.current = 'confirm';
    setPending(kind);
  }

  function back() {
    focusAfterSwap.current = pending;
    setPending(null);
  }

  async function onConfirm() {
    if (!pending || inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setSubmitting(true);
    onSubmittingChange?.(true);
    const result = await sendAppointmentAction(appointment.id, { kind: pending });
    inFlight.current = false;
    setSubmitting(false);
    onSubmittingChange?.(false);
    setPending(null);
    if (result.ok) {
      onDone(result.appointment);
      return;
    }
    if (isStaleStateError(result.code)) {
      onInvalidState(result.message);
      return;
    }
    focusAfterSwap.current = pending;
    setError(result.message);
  }

  return (
    <div className="flex flex-col gap-2">
      {pending ? (
        <div role="group" aria-label="Confirmar desfecho" className="flex items-center gap-2">
          <span className="text-sm">Marcar como “{OUTCOME_LABEL[pending]}”?</span>
          <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={back}>
            Voltar
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            size="sm"
            disabled={submitting || disabled}
            onClick={onConfirm}
          >
            Confirmar
          </Button>
        </div>
      ) : (
        <div role="group" aria-label="Desfecho" className="flex gap-2">
          {outcomes.map((kind) => (
            <Button
              key={kind}
              ref={(el) => {
                outcomeRefs.current[kind] = el;
              }}
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => choose(kind)}
            >
              {OUTCOME_LABEL[kind]}
            </Button>
          ))}
        </div>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
