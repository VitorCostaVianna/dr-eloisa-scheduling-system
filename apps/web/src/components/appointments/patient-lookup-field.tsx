'use client';

import { useId, useRef, useState } from 'react';
import type {
  PatientLookupRequest,
  PatientLookupResponse,
  PatientSummaryDto,
} from '@sistema-agendamento/shared-types';
import { apiFetch } from '@/lib/api-client';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export interface PatientLookupFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** Chamado quando o blur acha paciente pelo telefone (`POST /patients/lookup`; telefone nunca na URL). */
  onPatientFound: (patient: PatientSummaryDto) => void;
  disabled?: boolean;
}

export function PatientLookupField({
  value,
  onChange,
  onPatientFound,
  disabled,
}: PatientLookupFieldProps) {
  const id = `${useId()}-phone`;
  // Paciente achado na última busca; mostra "Paciente já cadastrado: {nome}".
  const [found, setFound] = useState<PatientSummaryDto | null>(null);
  // Só a busca mais recente conta: um blur antigo ou uma edição posterior a invalidam.
  const seq = useRef(0);

  async function onBlur() {
    const phone = value.trim();
    const mine = ++seq.current;
    if (!phone) {
      setFound(null);
      return;
    }
    try {
      const body: PatientLookupRequest = { phone };
      const res = await apiFetch('/patients/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (mine !== seq.current) return;
      // Telefone ainda inválido (400) ou falha: a busca é só ajuda, não bloqueia nem avisa.
      if (!res.ok) {
        setFound(null);
        return;
      }
      const { patient } = (await res.json()) as PatientLookupResponse;
      if (mine !== seq.current) return;
      setFound(patient);
      if (patient) onPatientFound(patient);
    } catch {
      if (mine === seq.current) setFound(null);
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>Telefone</Label>
      <Input
        id={id}
        type="tel"
        autoComplete="tel"
        value={value}
        disabled={disabled}
        onChange={(e) => {
          // Telefone mudou: a busca em voo e o paciente achado eram de outro número. Aplicar
          // a resposta antiga poria o e-mail de uma paciente na marcação de outra.
          ++seq.current;
          setFound(null);
          onChange(e.target.value);
        }}
        onBlur={onBlur}
      />
      {found && (
        <p role="status" className="text-xs text-muted-foreground">
          Paciente já cadastrado: {found.name}
        </p>
      )}
    </div>
  );
}
