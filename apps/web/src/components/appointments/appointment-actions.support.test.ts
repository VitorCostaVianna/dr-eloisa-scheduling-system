import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAppointmentDetail, isStaleStateError, sendAppointmentAction } from './appointment-actions';

// Camada W. Apoio do implementador (Tarefa 11): cada ação vai à sua rota e a resposta vira um
// resultado sem exceção; o 409 traz `currentStatus`/`conflicts` dos `details`.
vi.mock('@/lib/session-redirect', () => ({ redirectToLogin: vi.fn() }));

const fetchMock = vi.fn();
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const lastCall = () => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { path: new URL(url).pathname, method: init.method ?? 'GET', body: init.body };
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('[RN-36] ações do painel sobre um agendamento (apoio)', () => {
  it.each([
    ['RESCHEDULE', 'PATCH', `/appointments/${ID}/schedule`],
    ['EDIT_CONTACT', 'PATCH', `/appointments/${ID}/contact`],
    ['CANCEL', 'POST', `/appointments/${ID}/cancel`],
    ['COMPLETE', 'POST', `/appointments/${ID}/complete`],
    ['NO_SHOW', 'POST', `/appointments/${ID}/no-show`],
  ] as const)('[W] %s vai para %s %s', async (kind, method, path) => {
    fetchMock.mockResolvedValue(json(200, { id: ID, status: 'CONFIRMED' }));
    const request =
      kind === 'RESCHEDULE'
        ? { kind, body: { startAt: 'x', durationMinutes: 30, notifyPatient: false } }
        : kind === 'EDIT_CONTACT'
          ? { kind, body: { notes: null } }
          : kind === 'CANCEL'
            ? { kind, body: { notifyPatient: true } }
            : { kind };
    const result = await sendAppointmentAction(ID, request);
    expect(result).toEqual({ ok: true, appointment: { id: ID, status: 'CONFIRMED' } });
    expect(lastCall().path).toBe(path);
    expect(lastCall().method).toBe(method);
  });

  it('[W] concluído/faltou enviam corpo vazio ({})', async () => {
    fetchMock.mockResolvedValue(json(200, { id: ID }));
    await sendAppointmentAction(ID, { kind: 'COMPLETE' });
    expect(JSON.parse(lastCall().body as string)).toEqual({});
  });

  it('[W] 409 INVALID_STATE traz mensagem pt-BR e currentStatus', async () => {
    fetchMock.mockResolvedValue(
      json(409, { code: 'INVALID_STATE', details: { currentStatus: 'CANCELLED' } }),
    );
    const result = await sendAppointmentAction(ID, { kind: 'CANCEL', body: { notifyPatient: false } });
    expect(result).toEqual({
      ok: false,
      code: 'INVALID_STATE',
      message: 'Esse agendamento mudou enquanto você editava. Atualize a agenda.',
      currentStatus: 'CANCELLED',
    });
  });

  it('[W] 409 APPOINTMENT_OVERLAP traz os conflitos', async () => {
    const conflicts = [{ id: 'c', startAt: 'a', endAt: 'b', patientName: 'Ana', status: 'CONFIRMED' }];
    fetchMock.mockResolvedValue(json(409, { code: 'APPOINTMENT_OVERLAP', details: { conflicts } }));
    const result = await sendAppointmentAction(ID, {
      kind: 'RESCHEDULE',
      body: { startAt: 'x', durationMinutes: 30, notifyPatient: false },
    });
    expect(result).toMatchObject({ ok: false, code: 'APPOINTMENT_OVERLAP', conflicts });
  });

  it('[W] falha de rede ou corpo não-JSON: mensagem padrão, sem lançar', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('network'));
    expect(await sendAppointmentAction(ID, { kind: 'NO_SHOW' })).toEqual({
      ok: false,
      message: 'Algo deu errado. Tente de novo.',
    });
    fetchMock.mockResolvedValueOnce(new Response('<html>', { status: 502 }));
    expect(await sendAppointmentAction(ID, { kind: 'NO_SHOW' })).toEqual({
      ok: false,
      message: 'Algo deu errado. Tente de novo.',
    });
  });

  it('[W] detalhe: GET /appointments/:id; não-ok ou rede = null', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { id: ID }));
    expect(await fetchAppointmentDetail(ID)).toEqual({ id: ID });
    expect(lastCall()).toMatchObject({ path: `/appointments/${ID}`, method: 'GET' });
    fetchMock.mockResolvedValueOnce(json(404, { code: 'NOT_FOUND' }));
    expect(await fetchAppointmentDetail(ID)).toBeNull();
    fetchMock.mockRejectedValueOnce(new TypeError('network'));
    expect(await fetchAppointmentDetail(ID)).toBeNull();
  });

  it('[W] estado desatualizado: INVALID_STATE, ALREADY_STARTED, OUTCOME_TOO_EARLY e APPROVAL_EXPIRED recarregam', () => {
    expect(isStaleStateError('APPROVAL_EXPIRED')).toBe(true);
    expect(isStaleStateError('INVALID_STATE')).toBe(true);
    expect(isStaleStateError('ALREADY_STARTED')).toBe(true);
    expect(isStaleStateError('OUTCOME_TOO_EARLY')).toBe(true);
    expect(isStaleStateError('APPOINTMENT_OVERLAP')).toBe(false);
    expect(isStaleStateError(undefined)).toBe(false);
  });
});
