'use client';

import { useRef, useState } from 'react';
import type { RejectBatchResponse } from '@sistema-agendamento/shared-types';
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
import { sendRejectBatch } from './pending-actions';
import { PENDING_LABELS, PENDING_TEXTS } from './pending-texts';

export interface RejectBatchDialogProps {
  /** Pedidos selecionados (1..REJECT_BATCH_MAX). */
  ids: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Resposta 200 (o diálogo já fechou); `skipped` não é erro. */
  onDone: (response: RejectBatchResponse) => void;
}

export function RejectBatchDialog({ ids, open, onOpenChange, onDone }: RejectBatchDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setError(null);
  }

  function close() {
    // Envio em voo: a resposta ficaria sem tela.
    if (!inFlight.current) onOpenChange(false);
  }

  async function onConfirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setSubmitting(true);
    const result = await sendRejectBatch(ids);
    inFlight.current = false;
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onOpenChange(false);
    onDone(result.response);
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
          <DialogTitle>{PENDING_LABELS.batchDialog(ids.length)}</DialogTitle>
          <DialogDescription>{PENDING_TEXTS.batchDescription}</DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={submitting} onClick={close}>
            {PENDING_LABELS.back}
          </Button>
          <Button type="button" variant="destructive" disabled={submitting} onClick={onConfirm}>
            {PENDING_LABELS.confirmBatch}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
