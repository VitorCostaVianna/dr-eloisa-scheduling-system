import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AppointmentDto, ProcedureDto } from '@sistema-agendamento/shared-types';
import { clinicLocalToIso, minutesBetween } from '@/lib/clinic-time';
import { ContactForm, NEW_EMAIL_NOTICE } from './contact-form';
import { RescheduleForm } from './reschedule-form';

// Camada W. Apoio do implementador (Tarefa 11): remarcação (prévia com excludeAppointmentId,
// corpo do PATCH, 409) e edição de contato (só campos alterados, e-mail vazio = null, CA-2.19).
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.setConfig({ testTimeout: 15_000 });

const fetchMock = vi.fn();
const WAIT = { timeout: 3000 };
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROC: ProcedureDto = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Limpeza',
  durationMinutes: 45,
  active: true,
};

function appointment(overrides: Partial<AppointmentDto> = {}): AppointmentDto {
  return {
    id: ID,
    status: 'CONFIRMED',
    source: 'DENTIST',
    startAt: clinicLocalToIso('2026-11-10', '09:00'),
    endAt: clinicLocalToIso('2026-11-10', '09:30'),
    serviceId: null,
    procedureName: null,
    contactName: 'Maria',
    contactEmail: null,
    notes: null,
    patient: { id: 'p1', name: 'Maria', phone: '+5511988887777', email: null },
    patientDiffers: { name: false, email: false },
    confirmedAt: null,
    cancelledBy: null,
    cancelReason: null,
    closedAt: null,
    allowedActions: ['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT'],
    ...overrides,
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type Handler = (body: Record<string, unknown>) => Response;
function routeFetch(routes: Record<string, Handler>) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handler = routes[`${init.method ?? 'GET'} ${new URL(url).pathname}`];
    if (!handler) return json(404, { code: 'NOT_FOUND' });
    return handler(init.body ? JSON.parse(init.body as string) : {});
  });
}
const bodiesOf = (method: string, path: string) =>
  fetchMock.mock.calls
    .filter(([url, init]) => (init?.method ?? 'GET') === method && new URL(url).pathname === path)
    .map(([, init]) => JSON.parse((init as RequestInit).body as string) as Record<string, unknown>);

const okPreview: Handler = (b) =>
  json(200, { startAt: b.startAt, endAt: b.startAt, warnings: [], conflicts: [] });
const set = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => screen.getByRole('button', { name: 'Salvar' });

beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('minutesBetween', () => {
  it('[W] minutos entre dois instantes', () => {
    expect(minutesBetween(clinicLocalToIso('2026-11-10', '09:00'), clinicLocalToIso('2026-11-10', '10:15'))).toBe(75);
  });
});

describe('[RN-31] remarcação (apoio)', () => {
  it('[W] preenche data, hora e duração atuais e a prévia vai com excludeAppointmentId', async () => {
    routeFetch({ 'POST /appointments/preview': okPreview });
    render(
      <RescheduleForm
        appointment={appointment()}
        procedures={[PROC]}
        onDone={vi.fn()}
        onCancel={vi.fn()}
        onInvalidState={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('Data')).toHaveValue('2026-11-10');
    expect(screen.getByLabelText('Hora')).toHaveValue('09:00');
    expect(screen.getByLabelText('Duração (minutos)')).toHaveValue(30);
    await waitFor(() => expect(bodiesOf('POST', '/appointments/preview')).toHaveLength(1), WAIT);
    expect(bodiesOf('POST', '/appointments/preview')[0]).toEqual({
      startAt: clinicLocalToIso('2026-11-10', '09:00'),
      durationMinutes: 30,
      excludeAppointmentId: ID,
    });
  });

  it('[W] salvar: PATCH /schedule sem serviceId (mantém) e notifyPatient falso sem e-mail; onDone com o DTO', async () => {
    const updated = appointment({
      startAt: clinicLocalToIso('2026-11-10', '15:00'),
      endAt: clinicLocalToIso('2026-11-10', '15:30'),
    });
    routeFetch({
      'POST /appointments/preview': okPreview,
      [`PATCH /appointments/${ID}/schedule`]: () => json(200, updated),
    });
    const onDone = vi.fn();
    render(
      <RescheduleForm
        appointment={appointment()}
        procedures={[PROC]}
        onDone={onDone}
        onCancel={vi.fn()}
        onInvalidState={vi.fn()}
      />,
    );
    set('Hora', '15:00');
    await waitFor(() => expect(save()).toBeEnabled(), WAIT);
    fireEvent.click(save());
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(updated), WAIT);
    expect(bodiesOf('PATCH', `/appointments/${ID}/schedule`)).toEqual([
      { startAt: clinicLocalToIso('2026-11-10', '15:00'), durationMinutes: 30, notifyPatient: false },
    ]);
  });

  it('[W] trocar o procedimento envia serviceId e o "Avisar" reflete o checkbox com e-mail', async () => {
    routeFetch({
      'POST /appointments/preview': okPreview,
      [`PATCH /appointments/${ID}/schedule`]: () => json(200, appointment()),
    });
    render(
      <RescheduleForm
        appointment={appointment({ serviceId: PROC.id, procedureName: PROC.name, contactEmail: 'm@x.com' })}
        procedures={[PROC]}
        onDone={vi.fn()}
        onCancel={vi.fn()}
        onInvalidState={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Avisar paciente por e-mail' }));
    await waitFor(() => expect(save()).toBeEnabled(), WAIT);
    fireEvent.click(save());
    await waitFor(() => expect(bodiesOf('PATCH', `/appointments/${ID}/schedule`)).toHaveLength(1), WAIT);
    expect(bodiesOf('PATCH', `/appointments/${ID}/schedule`)[0]).toEqual({
      startAt: clinicLocalToIso('2026-11-10', '09:00'),
      durationMinutes: 30,
      notifyPatient: false,
    });
  });

  it('[W] 409 INVALID_STATE chama onInvalidState com a mensagem; 409 OVERLAP mostra os conflitos', async () => {
    let status = 'INVALID_STATE';
    routeFetch({
      'POST /appointments/preview': okPreview,
      [`PATCH /appointments/${ID}/schedule`]: () =>
        status === 'INVALID_STATE'
          ? json(409, { code: 'INVALID_STATE', details: { currentStatus: 'CANCELLED' } })
          : json(409, {
              code: 'APPOINTMENT_OVERLAP',
              details: {
                conflicts: [
                  {
                    id: 'c',
                    startAt: clinicLocalToIso('2026-11-10', '09:00'),
                    endAt: clinicLocalToIso('2026-11-10', '09:30'),
                    patientName: 'Ana Conflito',
                    status: 'CONFIRMED',
                  },
                ],
              },
            }),
    });
    const onInvalidState = vi.fn();
    render(
      <RescheduleForm
        appointment={appointment()}
        procedures={[PROC]}
        onDone={vi.fn()}
        onCancel={vi.fn()}
        onInvalidState={onInvalidState}
      />,
    );
    await waitFor(() => expect(save()).toBeEnabled(), WAIT);
    fireEvent.click(save());
    await waitFor(
      () =>
        expect(onInvalidState).toHaveBeenCalledWith(
          'Esse agendamento mudou enquanto você editava. Atualize a agenda.',
        ),
      WAIT,
    );
    status = 'OVERLAP';
    await waitFor(() => expect(save()).toBeEnabled(), WAIT);
    fireEvent.click(save());
    expect(await screen.findByText(/Ana Conflito/, {}, WAIT)).toBeInTheDocument();
    expect(screen.getByText('Esse horário conflita com outro agendamento.')).toBeInTheDocument();
  });
});

describe('[RN-38] edição de contato (apoio)', () => {
  it('[W] envia só o que mudou; e-mail apagado vai como null', async () => {
    routeFetch({ [`PATCH /appointments/${ID}/contact`]: () => json(200, appointment()) });
    const onDone = vi.fn();
    render(
      <ContactForm
        appointment={appointment({ contactEmail: 'm@x.com', notes: 'antiga' })}
        onDone={onDone}
        onCancel={vi.fn()}
        onInvalidState={vi.fn()}
      />,
    );
    set('E-mail', '');
    fireEvent.click(save());
    await waitFor(() => expect(onDone).toHaveBeenCalled(), WAIT);
    expect(bodiesOf('PATCH', `/appointments/${ID}/contact`)).toEqual([{ contactEmail: null }]);
  });

  it('[W] observação apagada vai como null; nome é aparado', async () => {
    routeFetch({ [`PATCH /appointments/${ID}/contact`]: () => json(200, appointment()) });
    render(
      <ContactForm
        appointment={appointment({ notes: 'antiga' })}
        onDone={vi.fn()}
        onCancel={vi.fn()}
        onInvalidState={vi.fn()}
      />,
    );
    set('Nome', '  Maria Souza ');
    set('Observação', '');
    fireEvent.click(save());
    await waitFor(() => expect(bodiesOf('PATCH', `/appointments/${ID}/contact`)).toHaveLength(1), WAIT);
    expect(bodiesOf('PATCH', `/appointments/${ID}/contact`)[0]).toEqual({
      contactName: 'Maria Souza',
      notes: null,
    });
  });

  it('[W] pedido PENDING: salva pelo mesmo PATCH; prazo vencido (409) chama onInvalidState', async () => {
    let expired = false;
    const pending = appointment({ status: 'PENDING', allowedActions: ['APPROVE', 'REJECT', 'EDIT_CONTACT'] });
    routeFetch({
      [`PATCH /appointments/${ID}/contact`]: () =>
        expired
          ? json(409, { code: 'APPROVAL_EXPIRED', details: { currentStatus: 'PENDING' } })
          : json(200, pending),
    });
    const onDone = vi.fn();
    const onInvalidState = vi.fn();
    render(
      <ContactForm appointment={pending} onDone={onDone} onCancel={vi.fn()} onInvalidState={onInvalidState} />,
    );
    set('Observação', 'Trazer exame');
    fireEvent.click(save());
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(pending), WAIT);
    expired = true;
    await waitFor(() => expect(save()).toBeEnabled(), WAIT);
    fireEvent.click(save());
    await waitFor(
      () =>
        expect(onInvalidState).toHaveBeenCalledWith(
          'O prazo para decidir esse pedido já passou. Atualize a lista.',
        ),
      WAIT,
    );
  });

  it('[W] nada mudou: volta sem enviar', () => {
    const onCancel = vi.fn();
    render(
      <ContactForm appointment={appointment()} onDone={vi.fn()} onCancel={onCancel} onInvalidState={vi.fn()} />,
    );
    fireEvent.click(save());
    expect(onCancel).toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[CA-2.19 apoio] incluir e-mail onde não havia mostra o aviso; sem e-mail, não', () => {
    render(
      <ContactForm appointment={appointment()} onDone={vi.fn()} onCancel={vi.fn()} onInvalidState={vi.fn()} />,
    );
    expect(screen.queryByText(NEW_EMAIL_NOTICE)).toBeNull();
    set('E-mail', 'maria@x.com');
    expect(screen.getByText(NEW_EMAIL_NOTICE)).toBeInTheDocument();
  });

  it('[W] nome vazio ou e-mail inválido: mensagem e nada enviado', () => {
    render(
      <ContactForm appointment={appointment()} onDone={vi.fn()} onCancel={vi.fn()} onInvalidState={vi.fn()} />,
    );
    set('Nome', ' ');
    fireEvent.click(save());
    expect(screen.getByText('Informe o nome do paciente (2 a 100 caracteres).')).toBeInTheDocument();
    set('Nome', 'Maria');
    set('E-mail', 'nao-e-email');
    fireEvent.click(save());
    expect(screen.getByText('E-mail inválido.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[W] 409 INVALID_STATE chama onInvalidState', async () => {
    routeFetch({
      [`PATCH /appointments/${ID}/contact`]: () => json(409, { code: 'INVALID_STATE', details: {} }),
    });
    const onInvalidState = vi.fn();
    render(
      <ContactForm
        appointment={appointment()}
        onDone={vi.fn()}
        onCancel={vi.fn()}
        onInvalidState={onInvalidState}
      />,
    );
    set('Observação', 'nova');
    fireEvent.click(save());
    await waitFor(() => expect(onInvalidState).toHaveBeenCalled(), WAIT);
  });
});
