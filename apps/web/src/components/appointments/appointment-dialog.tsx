'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import type { ProcedureDto } from '@sistema-agendamento/shared-types';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { AppointmentDetailDialog } from './appointment-detail';
import { AppointmentForm } from './appointment-form';

/** Data/hora pré-preenchidas no fuso da clínica ('YYYY-MM-DD', 'HH:mm'). */
export interface AppointmentDialogInitial {
  date?: string;
  time?: string;
}

export interface AppointmentDialogContextValue {
  openNew: (initial?: AppointmentDialogInitial) => void;
  /** Abre o detalhe de um agendamento (clique num bloco da agenda). */
  openDetail: (appointmentId: string) => void;
}

const AppointmentDialogContext = createContext<AppointmentDialogContextValue | null>(null);

/** null fora do provider: a WeekView sozinha (testes, leitura) não abre diálogo. */
export function useAppointmentDialog(): AppointmentDialogContextValue | null {
  return useContext(AppointmentDialogContext);
}

export interface AppointmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Só procedimentos ativos. */
  procedures: ProcedureDto[];
  initial?: AppointmentDialogInitial;
}

export function AppointmentDialog({
  open,
  onOpenChange,
  procedures,
  initial,
}: AppointmentDialogProps) {
  // Envio em voo: Esc, clique fora e "Cancelar" não fecham (a resposta ficaria sem tela).
  const [submitting, setSubmitting] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && submitting) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Novo agendamento</DialogTitle>
          <DialogDescription>Horários de Brasília.</DialogDescription>
        </DialogHeader>
        {/* Montado só com o diálogo aberto: cada abertura começa um formulário novo. */}
        {open && (
          <AppointmentForm
            procedures={procedures}
            initialDate={initial?.date}
            initialTime={initial?.time}
            onDone={() => {
              setSubmitting(false);
              onOpenChange(false);
            }}
            onCancel={() => onOpenChange(false)}
            onSubmittingChange={setSubmitting}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export interface AppointmentDialogProviderProps {
  /** Só procedimentos ativos. */
  procedures: ProcedureDto[];
  children: ReactNode;
}

/**
 * Dono dos diálogos da agenda. Client Component que recebe a agenda (Server Component) como
 * `children`; o botão "Novo agendamento" e o clique na grade abrem a marcação direta, e o clique
 * num agendamento abre o detalhe.
 */
export function AppointmentDialogProvider({ procedures, children }: AppointmentDialogProviderProps) {
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState<AppointmentDialogInitial | undefined>(undefined);
  const [detailId, setDetailId] = useState<string | null>(null);

  const value: AppointmentDialogContextValue = {
    openNew: (next) => {
      setInitial(next);
      setOpen(true);
    },
    openDetail: setDetailId,
  };

  return (
    <AppointmentDialogContext.Provider value={value}>
      {children}
      <AppointmentDialog
        open={open}
        onOpenChange={setOpen}
        procedures={procedures}
        initial={initial}
      />
      <AppointmentDetailDialog
        appointmentId={detailId}
        onOpenChange={(next) => {
          if (!next) setDetailId(null);
        }}
        procedures={procedures}
      />
    </AppointmentDialogContext.Provider>
  );
}

export function NewAppointmentButton() {
  const dialog = useAppointmentDialog();
  return (
    <Button type="button" onClick={() => dialog?.openNew()} disabled={!dialog}>
      Novo agendamento
    </Button>
  );
}
