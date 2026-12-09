'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  CANCELLATION_TOKEN_MAX,
  type AppointmentStatusName,
  type CancellationConfirmResponse,
  type CancellationLookupResponse,
  type CancellationTokenRequest,
  type CancelReasonName,
} from '@sistema-agendamento/shared-types';
import { SlotSummary } from '@/components/booking/slot-summary';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { readApiError } from '@/lib/api-errors';
import { publicFetch } from '@/lib/public-fetch';
import { CANCELLATION_LABELS, CANCELLATION_STATE_MESSAGES, CANCELLATION_TEXTS } from './cancellation-texts';

export { CANCELLATION_LABELS, CANCELLATION_STATE_MESSAGES, CANCELLATION_TEXTS } from './cancellation-texts';

type View =
  | { status: 'invalid' }
  | { status: 'error'; message: string }
  | { status: 'ok'; appointment: CancellationLookupResponse };

const STATUS_MESSAGES: Record<Exclude<AppointmentStatusName, 'CANCELLED'>, string> = {
  PENDING: CANCELLATION_STATE_MESSAGES.pending,
  CONFIRMED: CANCELLATION_STATE_MESSAGES.confirmed,
  COMPLETED: CANCELLATION_STATE_MESSAGES.completed,
  NO_SHOW: CANCELLATION_STATE_MESSAGES.noShow,
  REJECTED: CANCELLATION_STATE_MESSAGES.rejected,
  EXPIRED: CANCELLATION_STATE_MESSAGES.expired,
};

const CANCEL_REASON_MESSAGES: Record<CancelReasonName, string> = {
  PATIENT: CANCELLATION_STATE_MESSAGES.cancelledByPatient,
  DENTIST: CANCELLATION_STATE_MESSAGES.cancelledByClinic,
  BLOCK: CANCELLATION_STATE_MESSAGES.cancelledByClinic,
  APPROVAL_TIMEOUT: CANCELLATION_STATE_MESSAGES.cancelledApprovalTimeout,
};

function stateMessage({ status, cancelReason }: CancellationLookupResponse): string {
  if (status !== 'CANCELLED') return STATUS_MESSAGES[status];
  return cancelReason ? CANCEL_REASON_MESSAGES[cancelReason] : CANCELLATION_STATE_MESSAGES.cancelled;
}

/** O token só sai daqui no corpo do POST (spec 10.4): nunca em URL, storage ou log. */
function post(route: 'lookup' | 'confirm', token: string): Promise<Response> {
  const body: CancellationTokenRequest = { token };
  return publicFetch(`/public/cancellation/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
}

async function lookup(token: string): Promise<View> {
  // Vazio ou maior que o DTO aceita: a API responderia 400, então nem pergunta.
  if (token === '' || token.length > CANCELLATION_TOKEN_MAX) return { status: 'invalid' };
  try {
    const res = await post('lookup', token);
    if (res.ok) {
      return { status: 'ok', appointment: (await res.json()) as CancellationLookupResponse };
    }
    if (res.status === 429) return { status: 'error', message: CANCELLATION_TEXTS.tooManyRequests };
    const { code } = await readApiError(res);
    if (code === 'INVALID_LINK') return { status: 'invalid' };
  } catch {
    // Rede ou corpo ilegível: mesmo aviso de qualquer outra falha.
  }
  return { status: 'error', message: CANCELLATION_TEXTS.loadError };
}

/** O que a tela passa a mostrar depois do clique, ou o aviso que mantém o botão. */
async function confirm(
  token: string,
  appointment: CancellationLookupResponse,
): Promise<View | { status: 'failed'; message: string }> {
  try {
    const res = await post('confirm', token);
    if (res.ok) {
      // O motivo vem da API: com o prazo vencido é APPROVAL_TIMEOUT, não PATIENT (RN-54).
      const { status, cancelReason } = (await res.json()) as CancellationConfirmResponse;
      return { status: 'ok', appointment: { ...appointment, status, cancelReason, canCancel: false } };
    }
    if (res.status === 429) return { status: 'failed', message: CANCELLATION_TEXTS.tooManyRequests };
    const { code } = await readApiError(res);
    if (code === 'INVALID_LINK') return { status: 'invalid' };
    // Mudou enquanto a página estava aberta: mostra o estado atual.
    if (code === 'INVALID_STATE') return lookup(token);
  } catch {
    // Rede ou corpo ilegível: o botão continua e serve de nova tentativa.
  }
  return { status: 'failed', message: CANCELLATION_TEXTS.cancelError };
}

function Appointment({
  token,
  appointment,
  onChange,
}: {
  token: string;
  appointment: CancellationLookupResponse;
  onChange: (view: View) => void;
}) {
  const [cancelling, setCancelling] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function cancel() {
    if (inFlight.current) return;
    inFlight.current = true;
    setCancelling(true);
    setFailure(null);
    const result = await confirm(token, appointment);
    if (result.status === 'failed') setFailure(result.message);
    else onChange(result);
    inFlight.current = false;
    setCancelling(false);
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <p className="text-xl font-semibold tracking-tight text-balance">{stateMessage(appointment)}</p>
        {!appointment.canCancel &&
          (appointment.status === 'PENDING' || appointment.status === 'CONFIRMED') && (
            <p className="text-muted-foreground">{CANCELLATION_STATE_MESSAGES.alreadyStarted}</p>
          )}
      </div>
      <div className="flex flex-col gap-2">
        <SlotSummary
          startAt={appointment.startAt}
          detail={appointment.procedureName ?? CANCELLATION_TEXTS.noProcedure}
        />
        <p className="text-sm text-muted-foreground">{CANCELLATION_TEXTS.timeZone}</p>
      </div>
      {failure && (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
      {appointment.canCancel && (
        <Button
          variant="destructive"
          disabled={cancelling}
          onClick={cancel}
          className="h-13 rounded-xl text-base"
        >
          {cancelling ? CANCELLATION_LABELS.cancelling : CANCELLATION_LABELS.cancel}
        </Button>
      )}
    </div>
  );
}

// Colar outro link na mesma aba só troca o fragmento, sem recarregar a página.
function subscribeToHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}
const readToken = () => window.location.hash.slice(1);
// No HTML estático não há fragmento: `null` = ainda não lido.
const noToken = () => null;

/**
 * Cancelamento pelo link (CA-3.18, 3.19, 3.21, 3.28). Abrir só consulta; só o clique cancela
 * (RN-51).
 */
export function CancelByLink() {
  const token = useSyncExternalStore(subscribeToHash, readToken, noToken);
  const [reload, setReload] = useState(0);
  const key = `${reload}#${token}`;
  const [loaded, setLoaded] = useState<{ key: string; view: View } | null>(null);

  useEffect(() => {
    if (token === null) return;
    let stale = false;
    void lookup(token).then((view) => {
      if (!stale) setLoaded({ key, view });
    });
    return () => {
      stale = true;
    };
  }, [key, token]);

  const view = loaded?.key === key ? loaded.view : null;

  function content() {
    if (token === null || view === null) {
      return <p className="text-muted-foreground">{CANCELLATION_TEXTS.loading}</p>;
    }
    if (view.status === 'invalid') return <p>{CANCELLATION_TEXTS.invalidLink}</p>;
    if (view.status === 'error') {
      return (
        <div className="flex flex-col gap-4">
          <p>{view.message}</p>
          <Button
            variant="outline"
            onClick={() => setReload((n) => n + 1)}
            className="h-12 rounded-xl text-base"
          >
            {CANCELLATION_LABELS.retry}
          </Button>
        </div>
      );
    }
    return (
      <Appointment
        key={key}
        token={token}
        appointment={view.appointment}
        // Resposta de um link que já saiu da tela é descartada.
        onChange={(next) =>
          setLoaded((current) => (current?.key === key ? { key, view: next } : current))
        }
      />
    );
  }

  // Região viva sempre montada: o leitor de tela anuncia o resultado do lookup e do clique.
  return <div aria-live="polite">{content()}</div>;
}
