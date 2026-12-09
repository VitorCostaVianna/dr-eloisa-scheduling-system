'use client';

import { useEffect, useState } from 'react';
import type { OpsStatusResponse } from '@sistema-agendamento/shared-types';
import { apiFetch } from '@/lib/api-client';
import { OPS_TEXTS } from './ops-texts';

/** Aviso de e-mail que falhou de vez; lê `GET /ops/status` uma vez por carga. */
export function FailedNotificationsNotice() {
  const [failed, setFailed] = useState(0);

  // Sem dependência de rota: o layout não remonta na navegação, e a API limita cada rota
  // a 100/min por IP.
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await apiFetch('/ops/status');
        if (!res.ok) return;
        const body = (await res.json()) as OpsStatusResponse;
        if (active) setFailed(body.failedNotifications);
      } catch {
        // Aviso acessório: sem rede, a próxima carga tenta de novo.
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  if (failed === 0) return null;

  return (
    <p role="status" className="border-b bg-amber-50 px-6 py-2 text-sm text-amber-900">
      {OPS_TEXTS.failedNotifications(failed)}
    </p>
  );
}
