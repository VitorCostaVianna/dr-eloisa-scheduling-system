'use client';

import { memo, useCallback, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  REJECT_BATCH_MAX,
  type PendingAppointmentDto,
  type RejectBatchResponse,
} from '@sistema-agendamento/shared-types';
import { formatClinicDate, formatTimeRange, localDateOf } from '@/lib/clinic-time';
import { PATIENT_DIFFERS_LABEL } from '@/components/appointments/appointment-detail';
import { notifyPendingCountChanged } from '@/components/dashboard/pending-count-events';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { PendingDeadline } from './pending-deadline';
import { PENDING_LABELS, PENDING_TEXTS } from './pending-texts';
import { RejectBatchDialog } from './reject-batch-dialog';

export interface PendingListProps {
  /** Já vêm ordenados por início (GET /appointments/pending). */
  items: PendingAppointmentDto[];
  /** Instante ISO lido na borda (a página). */
  now: string;
}

interface PendingRowProps {
  item: PendingAppointmentDto;
  now: string;
  checked: boolean;
  onToggle: (id: string, checked: boolean) => void;
}

const PendingRow = memo(function PendingRow({ item, now, checked, onToggle }: PendingRowProps) {
  const when = `${formatClinicDate(localDateOf(item.startAt))}, ${formatTimeRange(item.startAt, item.endAt)}`;
  return (
    <li className="flex items-start gap-3 rounded-lg border p-3">
      <Checkbox
        className="mt-0.5"
        aria-label={PENDING_LABELS.selectRequest(item.contactName, when)}
        checked={checked}
        onCheckedChange={(next) => onToggle(item.id, next)}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1 [overflow-wrap:anywhere]">
        <Link
          href={`/dashboard/pedidos/${item.id}`}
          aria-label={PENDING_LABELS.openRequest(item.contactName, when)}
          className="font-medium underline"
        >
          {item.contactName}
        </Link>
        <p className="text-sm">{when}</p>
        <p className="text-sm text-muted-foreground">
          {item.procedureName ?? PENDING_TEXTS.noProcedure}
        </p>
        <PendingDeadline deadline={item.deadline} now={now} />
        {(item.differs.name || item.differs.email) && (
          <Badge variant="outline">{PATIENT_DIFFERS_LABEL}</Badge>
        )}
      </div>
    </li>
  );
});

/** Lista de pedidos com prazo, aviso de divergência, seleção múltipla e recusa em lote. */
export function PendingList({ items, now }: PendingListProps) {
  const router = useRouter();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // Cópia do que será recusado: a lista pode atualizar com o diálogo aberto.
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [batchOpen, setBatchOpen] = useState(false);
  const [outcome, setOutcome] = useState<RejectBatchResponse | null>(null);

  // Pedido que saiu da lista (decidido, vencido) deixa de contar na seleção.
  const selectedIds = items.filter((item) => selected.has(item.id)).map((item) => item.id);
  const tooMany = selectedIds.length > REJECT_BATCH_MAX;

  // Estável: marcar um pedido não redesenha as outras linhas (a lista pode passar de 100).
  const toggle = useCallback((id: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  function onBatchDone(response: RejectBatchResponse) {
    setOutcome(response);
    setSelected(new Set());
    notifyPendingCountChanged();
    router.refresh();
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <div role="status" className="flex flex-col gap-1 text-sm">
        {outcome && <p>{PENDING_TEXTS.batchRejected(outcome.rejected.length)}</p>}
        {outcome && outcome.skipped.length > 0 && (
          <p className="text-destructive">{PENDING_TEXTS.batchSkipped(outcome.skipped.length)}</p>
        )}
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{PENDING_TEXTS.empty}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={selectedIds.length === 0 || tooMany}
              onClick={() => {
                setOutcome(null);
                setBatchIds(selectedIds);
                setBatchOpen(true);
              }}
            >
              {PENDING_LABELS.rejectSelected}
            </Button>
            {tooMany && (
              <p className="text-sm text-destructive">
                {PENDING_TEXTS.tooManySelected(REJECT_BATCH_MAX)}
              </p>
            )}
          </div>
          <ul aria-label={PENDING_LABELS.list} className="flex flex-col gap-2">
            {items.map((item) => (
              <PendingRow
                key={item.id}
                item={item}
                now={now}
                checked={selected.has(item.id)}
                onToggle={toggle}
              />
            ))}
          </ul>
        </>
      )}
      <RejectBatchDialog
        ids={batchIds}
        open={batchOpen}
        onOpenChange={setBatchOpen}
        onDone={onBatchDone}
      />
    </div>
  );
}
