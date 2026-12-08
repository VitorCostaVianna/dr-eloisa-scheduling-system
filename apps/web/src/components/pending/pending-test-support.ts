// Apoio dos testes da camada W dos pedidos pendentes (Tarefa 9 da fatia 3): `apiFetch` sobre
// `fetch` mockado e DTOs com datas fixas.
import type { Mock } from 'vitest';
import type { AppointmentDto, PendingAppointmentDto } from '@sistema-agendamento/shared-types';
import { clinicLocalToIso, formatClinicDate, formatTimeRange, localDateOf } from '@/lib/clinic-time';

export const WAIT = { timeout: 3000 };
export const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const DETAIL_PATH = `/appointments/${ID}`;

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function apiError(status: number, code: string, details?: unknown): Response {
  return json(status, { statusCode: status, code, message: code, ...(details ? { details } : {}) });
}

export type Handler = (body: unknown) => Response | Promise<Response>;

/** Roteia o fetch por "MÉTODO /caminho"; rota não prevista responde 404 (e aparece no teste). */
export function routeFetch(fetchMock: Mock, routes: Record<string, Handler>) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
    const handler = routes[key];
    if (!handler) return json(404, { code: 'NOT_FOUND', message: key });
    return handler(init.body ? JSON.parse(init.body as string) : undefined);
  });
}

/** Corpos enviados a "MÉTODO /caminho", na ordem. */
export function bodiesTo(fetchMock: Mock, method: string, path: string): unknown[] {
  return fetchMock.mock.calls
    .filter(
      ([url, init]) =>
        ((init as RequestInit | undefined)?.method ?? 'GET') === method &&
        new URL(url as string).pathname === path,
    )
    .map(([, init]) => {
      const body = (init as RequestInit | undefined)?.body;
      return body ? (JSON.parse(body as string) as unknown) : undefined;
    });
}

/** Um pedido `PENDING` (segunda 09/11/2026, 09:00–09:30), sem divergência de cadastro. */
export function pendingDto(overrides: Partial<AppointmentDto> = {}): AppointmentDto {
  return {
    id: ID,
    status: 'PENDING',
    source: 'PUBLIC',
    startAt: clinicLocalToIso('2026-11-09', '09:00'),
    endAt: clinicLocalToIso('2026-11-09', '09:30'),
    serviceId: null,
    procedureName: null,
    contactName: 'Maria',
    contactEmail: 'maria@x.com',
    notes: null,
    patient: { id: 'p1', name: 'Maria', phone: '+5511988887777', email: 'maria@x.com' },
    patientDiffers: { name: false, email: false },
    confirmedAt: null,
    cancelledBy: null,
    cancelReason: null,
    closedAt: null,
    allowedActions: ['APPROVE', 'REJECT', 'EDIT_CONTACT'],
    ...overrides,
  };
}

export function listItem(
  n: number,
  overrides: Partial<PendingAppointmentDto> = {},
): PendingAppointmentDto {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    startAt: clinicLocalToIso('2026-11-09', '09:00'),
    endAt: clinicLocalToIso('2026-11-09', '09:30'),
    createdAt: clinicLocalToIso('2026-11-02', '10:00'),
    serviceId: null,
    procedureName: null,
    contactName: `Paciente ${n}`,
    deadline: { kind: 'AUTO_CANCEL', at: clinicLocalToIso('2026-11-08', '09:00') },
    differs: { name: false, email: false },
    ...overrides,
  };
}

export function whenOf(item: { startAt: string; endAt: string }): string {
  return `${formatClinicDate(localDateOf(item.startAt))}, ${formatTimeRange(item.startAt, item.endAt)}`;
}
