import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { messageFor } from '@/lib/api-errors';
import { clinicLocalToIso, formatClinicDate } from '@/lib/clinic-time';
import { BOOKING_FIELD_MESSAGES, BOOKING_TEXTS, BookingWidget } from './booking-widget';
import type { TurnstileWidgetProps } from './turnstile-widget';

// Apoio do implementador: respostas de erro que os testes de aceite não cobrem.
vi.mock('./turnstile-widget', () => ({
  TurnstileWidget: function FakeTurnstile({ onToken, resetSignal }: TurnstileWidgetProps) {
    useEffect(() => {
      onToken(`captcha-${resetSignal}`);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [resetSignal]);
    return null;
  },
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const MONDAY = '2026-11-09';
const LIMPEZA = { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', name: 'Limpeza', durationMinutes: 60 };
const fetchMock = vi.fn();
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
let posts: Response[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(clinicLocalToIso('2026-11-06', '12:00')));
  refresh.mockReset();
  posts = [];
  fetchMock.mockReset().mockImplementation(async (_url: string, init: RequestInit = {}) => {
    if (init.method === 'POST') {
      return (
        posts.shift() ??
        json(201, { id: 'a', status: 'PENDING', startAt: clinicLocalToIso(MONDAY, '10:00'), endAt: clinicLocalToIso(MONDAY, '10:30'), cancellationToken: 't' })
      );
    }
    return json(200, { days: [{ date: MONDAY, starts: [clinicLocalToIso(MONDAY, '10:00')] }] });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const field = (name: string) => screen.getByRole('textbox', { name });
const set = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const bodies = () =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === 'POST')
    .map(([, init]) => JSON.parse(init.body as string) as { idempotencyKey: string });
const send = () => screen.getByRole('button', { name: 'Enviar pedido' });

async function pickTime(user: ReturnType<typeof userEvent.setup>) {
  const group = await screen.findByRole('group', { name: 'Horários' });
  await user.click(within(group).getByRole('button', { name: '10:00' }));
}

async function readyForm() {
  const user = userEvent.setup();
  render(<BookingWidget procedures={[LIMPEZA]} />);
  await pickTime(user);
  set('Nome', 'Maria Silva');
  set('Telefone', '(31) 98888-7777');
  set('E-mail', 'maria@example.com');
  return user;
}

describe('[RN-11] erros da API no pedido', () => {
  it('[W] 400 com details.fields marca o campo (telefone só a API confere)', async () => {
    posts = [json(400, { code: 'VALIDATION_FAILED', message: 'x', details: { fields: ['phone'] } })];
    const user = await readyForm();
    await user.click(send());

    expect(await screen.findByText(BOOKING_FIELD_MESSAGES.phone)).toBeInTheDocument();
    expect(field('Telefone')).toHaveAttribute('aria-invalid', 'true');
    expect(field('Telefone')).toHaveFocus();
  });

  it('[W] 429: pede para esperar', async () => {
    posts = [json(429, { statusCode: 429 })];
    const user = await readyForm();
    await user.click(send());

    expect(await screen.findByRole('alert')).toHaveTextContent(BOOKING_TEXTS.tooManyRequests);
  });

  it('[W] PROCEDURE_INACTIVE: volta a "Sem procedimento" e relê a lista', async () => {
    posts = [json(422, { code: 'PROCEDURE_INACTIVE', message: 'x' })];
    const user = userEvent.setup();
    render(<BookingWidget procedures={[LIMPEZA]} />);
    await user.click(screen.getByRole('radio', { name: 'Limpeza (60 min)' }));
    await pickTime(user);
    set('Nome', 'Maria Silva');
    set('Telefone', '(31) 98888-7777');
    set('E-mail', 'maria@example.com');
    await user.click(send());

    await waitFor(() => expect(screen.getByRole('radio', { name: 'Sem procedimento' })).toBeChecked());
    expect(screen.getByRole('alert')).toHaveTextContent(messageFor('PROCEDURE_INACTIVE'));
    expect(refresh).toHaveBeenCalled();
  });

  it('[RN-17] desfazer uma mudança volta à chave daquele conteúdo', async () => {
    posts = [json(500, {}), json(500, {})];
    const user = await readyForm();
    for (const name of ['Maria Silva', 'Maria Souza', 'Maria Silva']) {
      set('Nome', name);
      await waitFor(() => expect(send()).toBeEnabled());
      const before = bodies().length;
      await user.click(send());
      await waitFor(() => expect(bodies()).toHaveLength(before + 1));
    }
    const [a, b, c] = bodies();
    expect(b.idempotencyKey).not.toBe(a.idempotencyKey);
    expect(c.idempotencyKey).toBe(a.idempotencyKey);
  });

  it('[W] tocar no dia que já está escolhido não desfaz o horário', async () => {
    const user = await readyForm();
    const days = screen.getByRole('group', { name: 'Dias com horário' });

    await user.click(within(days).getByRole('button', { name: formatClinicDate(MONDAY) }));

    expect(send()).toBeInTheDocument();
  });

  it('[W] a escolha do horário aparece escrita antes de enviar', async () => {
    await readyForm();
    expect(screen.getByTestId('chosen-slot')).toHaveTextContent(`${formatClinicDate(MONDAY)}10:00`);
  });
});
