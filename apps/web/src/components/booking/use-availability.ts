import { useEffect, useState } from 'react';
import {
  AVAILABILITY_MAX_DAYS,
  type AvailabilityResponse,
  type ErrorCode,
} from '@sistema-agendamento/shared-types';
import { DEFAULT_ERROR_MESSAGE, readApiError } from '@/lib/api-errors';
import { addDays, todayInClinic } from '@/lib/clinic-time';
import { publicFetch } from '@/lib/public-fetch';

export type Availability =
  | { status: 'loading' }
  | { status: 'error'; message: string; code?: ErrorCode }
  | { status: 'ok'; days: AvailabilityResponse['days'] };

async function load(serviceId: string | null): Promise<Availability> {
  try {
    const from = todayInClinic();
    const query = new URLSearchParams({ from, to: addDays(from, AVAILABILITY_MAX_DAYS - 1) });
    if (serviceId) query.set('serviceId', serviceId);
    const res = await publicFetch(`/public/availability?${query}`, { cache: 'no-store' });
    if (!res.ok) return { status: 'error', ...(await readApiError(res)) };
    const body = (await res.json()) as AvailabilityResponse;
    return { status: 'ok', days: body.days.filter((day) => day.starts.length > 0) };
  } catch {
    return { status: 'error', message: DEFAULT_ERROR_MESSAGE };
  }
}

/** Dias com horário livre nos próximos 31 dias; `reload` diferente pede de novo. */
export function useAvailability(serviceId: string | null, reload: number): Availability {
  const key = `${serviceId ?? ''}#${reload}`;
  const [loaded, setLoaded] = useState<{ key: string; value: Availability } | null>(null);

  useEffect(() => {
    // Resposta de um pedido que já não vale (trocou o procedimento) é descartada.
    let stale = false;
    void load(serviceId).then((value) => {
      if (!stale) setLoaded({ key, value });
    });
    return () => {
      stale = true;
    };
  }, [key, serviceId]);

  return loaded?.key === key ? loaded.value : { status: 'loading' };
}
