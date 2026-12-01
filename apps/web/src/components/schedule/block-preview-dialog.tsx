'use client';

import { useId, useRef, useState } from 'react';
import type { AffectedAppointmentDto, CreateBlockRequest } from '@sistema-agendamento/shared-types';
import { apiFetch } from '@/lib/api-client';
import { DEFAULT_ERROR_MESSAGE, messageFor, parseErrorCode } from '@/lib/api-errors';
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
import { formatClinicDate, formatTimeRange, localDateOf } from '@/lib/clinic-time';

export interface BlockPreviewDialogProps {
  open: boolean;
  /** Corpo base do bloqueio (o mesmo que o form enviaria), sem affectedIds/keepIds. */
  request: CreateBlockRequest;
  /** Agendamentos que o bloqueio atinge, vindos da prévia. */
  affected: AffectedAppointmentDto[];
  /** "Fechar"/Esc: nenhuma requisição além da prévia. */
  onClose: () => void;
  /** Bloqueio criado: quem hospeda fecha, atualiza e limpa o form. */
  onDone: () => void;
  /** Mensagem ao abrir (ex.: 409 depois de uma prévia vazia). */
  initialError?: string | null;
}

/** Sem lista utilizável no 409: confirmar de novo daria o mesmo 409 (laço sem saída). */
const STALE_WITHOUT_LIST =
  'A lista de agendamentos afetados mudou. Feche e crie o bloqueio de novo para ver a lista atual.';

function isAffected(v: unknown): v is AffectedAppointmentDto {
  if (typeof v !== 'object' || v === null) return false;
  const a = v as Record<string, unknown>;
  return (
    typeof a.id === 'string' &&
    typeof a.startAt === 'string' &&
    typeof a.endAt === 'string' &&
    typeof a.patientName === 'string' &&
    (a.procedureName === null || typeof a.procedureName === 'string') &&
    (a.status === 'PENDING' || a.status === 'CONFIRMED') &&
    typeof a.hasEmail === 'boolean'
  );
}

/** `details.affected` de um 409 BLOCK_AFFECTED_CHANGED; malformado -> null (não renderiza lixo). */
export function parseAffectedList(value: unknown): AffectedAppointmentDto[] | null {
  return Array.isArray(value) && value.every(isAffected) ? value : null;
}

/** Prévia do bloqueio: quem seria cancelado e quem ela quer manter (RN-43). Dono da confirmação. */
export function BlockPreviewDialog({
  open,
  request,
  affected: initialAffected,
  onClose,
  onDone,
  initialError = null,
}: BlockPreviewDialogProps) {
  const uid = useId();
  const [affected, setAffected] = useState(initialAffected);
  // Padrão: cancelar todos (RN-43); ela marca quem quer manter.
  const [keepIds, setKeepIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(initialError);
  // 409 sem lista válida: só resta fechar e refazer a prévia.
  const [stale, setStale] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // `submitting` só desabilita no próximo render; o ref barra o 2º clique do mesmo tick.
  const inFlight = useRef(false);

  function onKeepChange(id: string, keep: boolean) {
    setKeepIds((prev) =>
      keep ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((k) => k !== id),
    );
  }

  function close() {
    // Envio em voo: a resposta ficaria sem tela.
    if (inFlight.current) return;
    onClose();
  }

  async function onConfirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch('/blocks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...request,
          affectedIds: affected.map((a) => a.id),
          keepIds: affected.filter((a) => keepIds.includes(a.id)).map((a) => a.id),
        }),
      });
      if (res.ok) {
        onDone();
        return;
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        setError(DEFAULT_ERROR_MESSAGE);
        return;
      }
      const code = parseErrorCode(body);
      if (code === 'BLOCK_AFFECTED_CHANGED') {
        const next = parseAffectedList(
          (body as { details?: { affected?: unknown } }).details?.affected,
        );
        if (!next) {
          setStale(true);
          setError(STALE_WITHOUT_LIST);
          return;
        }
        // A marcação vale só para quem continua na lista.
        setAffected(next);
        setKeepIds((prev) => prev.filter((id) => next.some((a) => a.id === id)));
      }
      setError(messageFor(code));
    } catch {
      setError(DEFAULT_ERROR_MESSAGE);
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{`Este bloqueio atinge ${affected.length} agendamento(s)`}</DialogTitle>
          <DialogDescription>
            Os agendamentos sem &quot;Manter&quot; serão cancelados.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex max-h-80 flex-col gap-2 overflow-y-auto" data-testid="block-affected-list">
          {affected.map((a) => {
            const textId = `${uid}-${a.id}`;
            return (
            <li
              key={a.id}
              data-appointment-id={a.id}
              className="flex items-center justify-between gap-3 rounded-md border p-2 text-sm"
            >
              <span id={textId}>
                {formatClinicDate(localDateOf(a.startAt))} {formatTimeRange(a.startAt, a.endAt)}{' '}
                {a.patientName}
                {a.procedureName ? ` · ${a.procedureName}` : ''}
                {a.status === 'PENDING' ? ' · pendente' : ''}
                {a.hasEmail ? ' · será avisado por e-mail' : ''}
              </span>
              <label className="flex items-center gap-2">
                <Checkbox
                  aria-describedby={textId}
                  disabled={submitting}
                  checked={keepIds.includes(a.id)}
                  onCheckedChange={(checked) => onKeepChange(a.id, checked === true)}
                />
                Manter
              </label>
            </li>
            );
          })}
        </ul>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={submitting} onClick={close}>
            Fechar
          </Button>
          <Button type="button" disabled={submitting || stale} onClick={onConfirm}>
            Confirmar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
