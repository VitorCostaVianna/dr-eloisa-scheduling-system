'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AppointmentDto, DentistAction, ProcedureDto } from '@sistema-agendamento/shared-types';
import { formatClinicDate, formatTimeRange, localDateOf } from '@/lib/clinic-time';
import { notifyPendingCountChanged } from '@/components/dashboard/pending-count-events';
import { PENDING_LABELS } from '@/components/pending/pending-texts';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { APPOINTMENT_STATUS_LABEL, fetchAppointmentDetail } from './appointment-actions';
import { ApproveDialog } from './approve-dialog';
import { CancelDialog } from './cancel-dialog';
import { ContactForm } from './contact-form';
import { OutcomeActions, type OutcomeKind } from './outcome-actions';
import { PatientDivergence } from './patient-divergence';
import { RejectDialog } from './reject-dialog';
import { RescheduleForm } from './reschedule-form';

export const PATIENT_DIFFERS_LABEL = 'Dados diferentes do cadastro';
const LOAD_FAILED = 'Não foi possível carregar o agendamento. Tente de novo.';

/** RN-15: o contato do agendamento difere do cadastro do paciente (nome ou e-mail). */
export function showsPatientDiffers(appointment: AppointmentDto): boolean {
  return appointment.patientDiffers.name || appointment.patientDiffers.email;
}

const OUTCOMES: OutcomeKind[] = ['COMPLETE', 'NO_SHOW'];

type Mode = 'view' | 'reschedule' | 'contact';

export interface AppointmentDetailProps {
  appointmentId: string;
  /** Só procedimentos ativos (remarcação e aprovação). */
  procedures: ProcedureDto[];
  /** Envio em voo (o diálogo não fecha com envio em voo). */
  onSubmittingChange?: (submitting: boolean) => void;
}

/**
 * Detalhe de um agendamento e as ações do painel. Os botões vêm só de `allowedActions` (RN-36):
 * a tela não calcula tempo. Um 409 INVALID_STATE mostra a mensagem, atualiza a agenda e recarrega
 * o detalhe com o estado atual (CA-2.14).
 */
export function AppointmentDetail({
  appointmentId,
  procedures,
  onSubmittingChange,
}: AppointmentDetailProps) {
  const router = useRouter();
  const [appointment, setAppointment] = useState<AppointmentDto | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('view');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [decision, setDecision] = useState<'approve' | 'reject' | null>(null);
  // Cada incremento pede uma nova leitura do detalhe (409 → estado atual).
  const [readRequest, setReadRequest] = useState(0);
  // Entre o 409 e a releitura, as ações mostradas podem não valer mais: ficam desabilitadas.
  const [reloading, setReloading] = useState(false);
  // O elemento focado some na troca de modo (botão → formulário, cancelar → detalhe): depois do
  // render, o foco vai para o primeiro campo do formulário ou para o próprio detalhe.
  const sectionRef = useRef<HTMLElement>(null);
  const focusAfterRender = useRef(false);
  // Só a leitura mais recente vale: uma resposta atrasada não sobrescreve a nova nem o DTO
  // que uma ação acabou de devolver.
  const readSeq = useRef(0);

  useEffect(() => {
    const seq = ++readSeq.current;
    let active = true;
    void fetchAppointmentDetail(appointmentId).then((dto) => {
      if (!active || seq !== readSeq.current) return;
      setReloading(false);
      if (dto) {
        setAppointment(dto);
        setLoadFailed(false);
      } else {
        setLoadFailed(true);
      }
    });
    return () => {
      active = false;
    };
  }, [appointmentId, readRequest]);

  useEffect(() => {
    if (!focusAfterRender.current) return;
    focusAfterRender.current = false;
    const section = sectionRef.current;
    const field = section?.querySelector<HTMLElement>('form input, form textarea');
    (mode === 'view' ? section : field)?.focus();
  }, [mode, appointment]);

  /** Ação concluída: o detalhe passa a mostrar o agendamento devolvido e a agenda atualiza. */
  function onDone(updated: AppointmentDto) {
    if (appointment?.status === 'PENDING') notifyPendingCountChanged();
    setDecision(null);
    readSeq.current++;
    setAppointment(updated);
    setReloading(false);
    setLoadFailed(false);
    setNotice(null);
    focusAfterRender.current = true;
    setMode('view');
    router.refresh();
  }

  /** 409 INVALID_STATE (CA-2.14): o que a tela mostrava não vale mais; relê da API. */
  function onInvalidState(message: string) {
    if (appointment?.status === 'PENDING') notifyPendingCountChanged();
    setNotice(message);
    setMode('view');
    setCancelOpen(false);
    setDecision(null);
    reload();
  }

  /** Relê o detalhe e a página: o que está na tela pode ter mudado. */
  function reload() {
    setReloading(true);
    focusAfterRender.current = true;
    router.refresh();
    setReadRequest((n) => n + 1);
  }

  function decide(next: 'approve' | 'reject') {
    setNotice(null);
    setDecision(next);
  }

  function goTo(next: Mode) {
    setNotice(null);
    focusAfterRender.current = true;
    setMode(next);
  }

  const allowed = new Set<DentistAction>(appointment?.allowedActions ?? []);
  const outcomes = OUTCOMES.filter((kind) => allowed.has(kind));
  const hasMainActions = (
    ['APPROVE', 'REJECT', 'RESCHEDULE', 'EDIT_CONTACT', 'CANCEL'] as const
  ).some((action) => allowed.has(action));

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label="Detalhe do agendamento"
      data-appointment-id={appointmentId}
      data-status={appointment?.status}
      className="flex flex-col gap-4 outline-none"
    >
      <div aria-live="polite" className="flex flex-col gap-2">
        {notice && (
          <Alert variant="destructive">
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        )}
        {loadFailed && (
          <Alert variant="destructive">
            <AlertDescription>{LOAD_FAILED}</AlertDescription>
          </Alert>
        )}
      </div>
      {!appointment ? (
        !loadFailed && <p className="text-sm text-muted-foreground">Carregando…</p>
      ) : mode === 'reschedule' ? (
        <RescheduleForm
          appointment={appointment}
          procedures={procedures}
          onDone={onDone}
          onCancel={() => goTo('view')}
          onInvalidState={onInvalidState}
          onSubmittingChange={onSubmittingChange}
        />
      ) : mode === 'contact' ? (
        <ContactForm
          appointment={appointment}
          onDone={onDone}
          onCancel={() => goTo('view')}
          onInvalidState={onInvalidState}
          onSubmittingChange={onSubmittingChange}
        />
      ) : (
        <>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm [&>dd]:[overflow-wrap:anywhere]">
            <dt className="font-medium">Nome</dt>
            <dd data-field="contactName" className="flex flex-wrap items-center gap-2">
              {appointment.contactName}
              {showsPatientDiffers(appointment) && (
                <Badge variant="outline">{PATIENT_DIFFERS_LABEL}</Badge>
              )}
            </dd>
            <dt className="font-medium">Telefone</dt>
            <dd data-field="phone">{appointment.patient.phone}</dd>
            <dt className="font-medium">E-mail</dt>
            <dd data-field="contactEmail">{appointment.contactEmail ?? 'Sem e-mail'}</dd>
            <dt className="font-medium">Procedimento</dt>
            <dd data-field="procedure">{appointment.procedureName ?? 'Sem procedimento'}</dd>
            <dt className="font-medium">Horário</dt>
            <dd data-field="time">
              {`${formatClinicDate(localDateOf(appointment.startAt))}, ${formatTimeRange(appointment.startAt, appointment.endAt)}`}
            </dd>
            <dt className="font-medium">Status</dt>
            <dd data-field="status">{APPOINTMENT_STATUS_LABEL[appointment.status]}</dd>
            <dt className="font-medium">Observação</dt>
            <dd data-field="notes" className="whitespace-pre-wrap">
              {appointment.notes ?? 'Sem observação'}
            </dd>
          </dl>
          <PatientDivergence
            appointment={appointment}
            disabled={reloading}
            onUpdated={() => {
              setNotice(null);
              reload();
            }}
            onSubmittingChange={onSubmittingChange}
          />
          {/* RN-36: cada botão só se a API disse que a ação vale agora. */}
          {hasMainActions && (
            <div role="group" aria-label="Ações" className="flex flex-wrap gap-2">
              {allowed.has('APPROVE') && (
                <Button type="button" disabled={reloading} onClick={() => decide('approve')}>
                  {PENDING_LABELS.approve}
                </Button>
              )}
              {allowed.has('REJECT') && (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={reloading}
                  onClick={() => decide('reject')}
                >
                  {PENDING_LABELS.reject}
                </Button>
              )}
              {allowed.has('RESCHEDULE') && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={reloading}
                  onClick={() => goTo('reschedule')}
                >
                  Remarcar
                </Button>
              )}
              {allowed.has('EDIT_CONTACT') && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={reloading}
                  onClick={() => goTo('contact')}
                >
                  Editar contato
                </Button>
              )}
              {allowed.has('CANCEL') && (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={reloading}
                  onClick={() => {
                    setNotice(null);
                    setCancelOpen(true);
                  }}
                >
                  Cancelar agendamento
                </Button>
              )}
            </div>
          )}
          <OutcomeActions
            appointment={appointment}
            outcomes={outcomes}
            onDone={onDone}
            onInvalidState={onInvalidState}
            onSubmittingChange={onSubmittingChange}
            disabled={reloading}
          />
          {allowed.has('APPROVE') && (
            <ApproveDialog
              appointment={appointment}
              procedures={procedures}
              open={decision === 'approve'}
              onOpenChange={(next) => setDecision(next ? 'approve' : null)}
              onDone={onDone}
              onInvalidState={onInvalidState}
              onSubmittingChange={onSubmittingChange}
            />
          )}
          {allowed.has('REJECT') && (
            <RejectDialog
              appointment={appointment}
              open={decision === 'reject'}
              onOpenChange={(next) => setDecision(next ? 'reject' : null)}
              onDone={onDone}
              onInvalidState={onInvalidState}
              onSubmittingChange={onSubmittingChange}
            />
          )}
          {allowed.has('CANCEL') && (
            <CancelDialog
              appointment={appointment}
              open={cancelOpen}
              onOpenChange={setCancelOpen}
              onDone={onDone}
              onInvalidState={onInvalidState}
              onSubmittingChange={onSubmittingChange}
            />
          )}
        </>
      )}
    </section>
  );
}

export interface AppointmentDetailDialogProps {
  /** Agendamento aberto; null = fechado. */
  appointmentId: string | null;
  onOpenChange: (open: boolean) => void;
  /** Só procedimentos ativos. */
  procedures: ProcedureDto[];
}

/** Diálogo que hospeda o detalhe; aberto pelo clique num bloco da agenda. */
export function AppointmentDetailDialog({
  appointmentId,
  onOpenChange,
  procedures,
}: AppointmentDetailDialogProps) {
  // Envio em voo: Esc, clique fora e o "X" não fecham (a resposta ficaria sem tela).
  const [submitting, setSubmitting] = useState(false);
  return (
    <Dialog
      open={appointmentId !== null}
      onOpenChange={(next) => {
        if (!next && submitting) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Agendamento</DialogTitle>
          <DialogDescription>Horários de Brasília.</DialogDescription>
        </DialogHeader>
        {/* `key`: outro agendamento começa um detalhe novo. */}
        {appointmentId !== null && (
          <AppointmentDetail
            key={appointmentId}
            appointmentId={appointmentId}
            procedures={procedures}
            onSubmittingChange={setSubmitting}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
