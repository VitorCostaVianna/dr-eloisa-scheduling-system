'use client';

import { useRef, useState } from 'react';
import type {
  AppointmentDto,
  PatientSummaryDto,
  UpdatePatientRequest,
} from '@sistema-agendamento/shared-types';
import { sendPatientUpdate } from '@/components/pending/pending-actions';
import { PENDING_LABELS, PENDING_TEXTS } from '@/components/pending/pending-texts';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

export interface PatientDivergenceProps {
  appointment: AppointmentDto;
  disabled?: boolean;
  /** Cadastro atualizado: quem hospeda relê o detalhe. */
  onUpdated: (patient: PatientSummaryDto) => void;
  onSubmittingChange?: (submitting: boolean) => void;
}

/** RN-15: mostra o cadastro atual e "Atualizar cadastro"; sem divergência, não mostra nada. */
export function PatientDivergence({
  appointment,
  disabled,
  onUpdated,
  onSubmittingChange,
}: PatientDivergenceProps) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const { patient, patientDiffers, contactName, contactEmail } = appointment;
  if (!patientDiffers.name && !patientDiffers.email) return null;

  async function onUpdate() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setSubmitting(true);
    onSubmittingChange?.(true);
    // Só o que difere: e-mail ausente no pedido não apaga o do cadastro.
    const body: UpdatePatientRequest = {
      ...(patientDiffers.name ? { name: contactName } : {}),
      ...(patientDiffers.email ? { email: contactEmail } : {}),
    };
    const result = await sendPatientUpdate(patient.id, body);
    inFlight.current = false;
    setSubmitting(false);
    onSubmittingChange?.(false);
    if (result.ok) onUpdated(result.patient);
    else setError(result.message);
  }

  return (
    <div className="flex flex-col items-start gap-2 rounded-lg border p-3 text-sm">
      <p className="[overflow-wrap:anywhere]">
        {PENDING_TEXTS.patientRecord(patient.name, patient.email)}
      </p>
      <Button type="button" variant="outline" disabled={disabled || submitting} onClick={onUpdate}>
        {PENDING_LABELS.updatePatient}
      </Button>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
