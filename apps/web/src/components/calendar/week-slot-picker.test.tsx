import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppointmentDialogProvider } from '@/components/appointments/appointment-dialog';
import { slotTimeAt, WeekSlotPicker } from './week-slot-picker';

// Camada W. Clique na grade abre a marcação com a hora arredondada para baixo a 15 min.
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const FIRST = 7 * 60;
const LAST = 19 * 60;
const HEIGHT = 720; // 1 px por minuto, 07:00–19:00

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  // A prévia pode sair ao abrir com data/hora: responde sem avisos.
  fetchMock.mockImplementation(async (_url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(init.body as string) : {};
    return new Response(
      JSON.stringify({ startAt: body.startAt, endAt: body.startAt, warnings: [], conflicts: [], patient: null }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('[RN-30] clique na grade (WeekSlotPicker)', () => {
  it('[W] slotTimeAt arredonda para baixo a 15 min', () => {
    expect(slotTimeAt(0, HEIGHT, FIRST, LAST)).toBe('07:00');
    expect(slotTimeAt(180, HEIGHT, FIRST, LAST)).toBe('10:00');
    expect(slotTimeAt(194, HEIGHT, FIRST, LAST)).toBe('10:00');
    expect(slotTimeAt(195, HEIGHT, FIRST, LAST)).toBe('10:15');
    expect(slotTimeAt(270, HEIGHT, FIRST, LAST)).toBe('11:30');
  });

  it('[W] slotTimeAt escala pela altura da coluna (960 px para 12 h)', () => {
    // 80 px por hora: 240 px = 3 h depois das 07:00
    expect(slotTimeAt(240, 960, FIRST, LAST)).toBe('10:00');
    expect(slotTimeAt(259, 960, FIRST, LAST)).toBe('10:00');
    expect(slotTimeAt(260, 960, FIRST, LAST)).toBe('10:15');
  });

  it('[W] slotTimeAt fica dentro da grade: acima do topo = 07:00, na base = 18:45', () => {
    expect(slotTimeAt(-10, HEIGHT, FIRST, LAST)).toBe('07:00');
    expect(slotTimeAt(HEIGHT, HEIGHT, FIRST, LAST)).toBe('18:45');
    expect(slotTimeAt(HEIGHT + 50, HEIGHT, FIRST, LAST)).toBe('18:45');
  });

  it('[W] fora do AppointmentDialogProvider não renderiza nada', () => {
    const { container } = render(<WeekSlotPicker date="2026-11-09" firstMinute={FIRST} lastMinute={LAST} />);
    expect(container.querySelector('[data-slot-picker]')).toBeNull();
  });

  it('[W] clique a 185 px do topo da coluna de 09/11 abre "Novo agendamento" com 2026-11-09 e 10:00', async () => {
    // Dado a coluna com 720 px, topo em y = 100
    const { container } = render(
      <AppointmentDialogProvider procedures={[]}>
        <WeekSlotPicker date="2026-11-09" firstMinute={FIRST} lastMinute={LAST} />
      </AppointmentDialogProvider>,
    );
    const picker = container.querySelector('[data-slot-picker="2026-11-09"]') as HTMLElement;
    expect(picker).not.toBeNull();
    picker.getBoundingClientRect = () =>
      ({ top: 100, y: 100, left: 0, x: 0, width: 120, height: HEIGHT, right: 120, bottom: 100 + HEIGHT, toJSON: () => ({}) }) as DOMRect;

    // Quando clica 185 px abaixo do topo
    fireEvent.click(picker, { clientY: 100 + 185, clientX: 60 });

    // Então o diálogo abre com a data e a hora do clique
    const dialog = await screen.findByRole('dialog', { name: 'Novo agendamento' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByLabelText('Data')).toHaveValue('2026-11-09');
    expect(screen.getByLabelText('Hora')).toHaveValue('10:00');
  });
});
