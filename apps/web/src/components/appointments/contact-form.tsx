'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  EMAIL_MAX,
  editContactFormSchema,
  NAME_MAX,
  NOTES_MAX,
  type AppointmentDto,
  type EditContactRequest,
} from '@sistema-agendamento/shared-types';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { isStaleStateError, sendAppointmentAction } from './appointment-actions';
import { FIELD_MESSAGES as APPOINTMENT_FIELD_MESSAGES, INVALID_FORM } from './appointment-form';

/** CA-2.19: ao incluir e-mail, nada é enviado agora; só os próximos e-mails levam o link. */
export const NEW_EMAIL_NOTICE =
  'O paciente passa a receber o link de cancelamento nos próximos e-mails.';

// Mesmas mensagens da marcação; aqui os campos têm os nomes do contrato de edição.
const FIELD_MESSAGES: Record<string, string> = {
  contactName: APPOINTMENT_FIELD_MESSAGES.name,
  contactEmail: APPOINTMENT_FIELD_MESSAGES.email,
  notes: APPOINTMENT_FIELD_MESSAGES.notes,
};

export interface ContactFormProps {
  appointment: AppointmentDto;
  /** Salvo: recebe o agendamento devolvido pela API. */
  onDone: (updated: AppointmentDto) => void;
  /** "Voltar" para o detalhe (também quando nada mudou). */
  onCancel: () => void;
  /** 409 INVALID_STATE: quem hospeda mostra a mensagem, faz refresh e recarrega o detalhe. */
  onInvalidState: (message: string) => void;
  /** Envio em voo (o diálogo não fecha com envio em voo). */
  onSubmittingChange?: (submitting: boolean) => void;
}

/**
 * Edição de contato e observação. O telefone é a identidade do paciente (RN-38): aparece
 * como texto, nunca como campo.
 */
export function ContactForm({
  appointment,
  onDone,
  onCancel,
  onInvalidState,
  onSubmittingChange,
}: ContactFormProps) {
  const uid = useId();
  const id = (suffix: string) => `${uid}-${suffix}`;
  const [contactName, setContactName] = useState(appointment.contactName);
  const [contactEmail, setContactEmail] = useState(appointment.contactEmail ?? '');
  const [notes, setNotes] = useState(appointment.notes ?? '');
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

  const hadEmail = (appointment.contactEmail ?? '') !== '';
  const addsEmail = !hadEmail && contactEmail.trim() !== '';

  /** Só o que mudou vai no corpo: e-mail igual não gira o token do link à toa. */
  function changes(): EditContactRequest {
    const body: EditContactRequest = {};
    if (contactName.trim() !== appointment.contactName) body.contactName = contactName.trim();
    const email = contactEmail.trim();
    if (email !== (appointment.contactEmail ?? '')) body.contactEmail = email === '' ? null : email;
    if (notes !== (appointment.notes ?? '')) body.notes = notes.trim() === '' ? null : notes;
    return body;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setError(null);
    const body = changes();
    if (Object.keys(body).length === 0) {
      onCancel();
      return;
    }
    const parsed = editContactFormSchema.safeParse(body);
    if (!parsed.success) {
      const field = String(parsed.error.issues[0]?.path[0] ?? '');
      setError(FIELD_MESSAGES[field] ?? INVALID_FORM);
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    onSubmittingChange?.(true);
    const result = await sendAppointmentAction(appointment.id, {
      kind: 'EDIT_CONTACT',
      body: parsed.data,
    });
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
    setError(result.message);
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      aria-label="Editar contato"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Telefone</span>
        <span data-field="phone">{appointment.patient.phone}</span>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id('name')}>Nome</Label>
        <Input
          id={id('name')}
          name="contactName"
          autoComplete="off"
          maxLength={NAME_MAX}
          value={contactName}
          onChange={(e) => setContactName(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id('email')}>E-mail</Label>
        <Input
          id={id('email')}
          name="contactEmail"
          type="email"
          autoComplete="off"
          maxLength={EMAIL_MAX}
          value={contactEmail}
          onChange={(e) => setContactEmail(e.target.value)}
        />
        {addsEmail && <p className="text-xs text-muted-foreground">{NEW_EMAIL_NOTICE}</p>}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id('notes')}>Observação</Label>
        <Textarea
          id={id('notes')}
          name="notes"
          maxLength={NOTES_MAX}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">Não informe dados de saúde detalhados.</p>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>
          Voltar
        </Button>
        <Button type="submit" disabled={submitting}>
          Salvar
        </Button>
      </div>
    </form>
  );
}
