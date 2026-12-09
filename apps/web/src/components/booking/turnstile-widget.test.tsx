import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { TurnstileWidget, type TurnstileRenderOptions } from './turnstile-widget';

// O next/script não carrega nada no jsdom: a costura entrega só o `onReady`/`onError`.
const script = vi.hoisted(() => ({ fail: false }));
vi.mock('next/script', () => ({
  default: function FakeScript({ onReady, onError }: { onReady: () => void; onError: () => void }) {
    useEffect(() => {
      if (script.fail) onError();
      else onReady();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
  },
}));

const api = { render: vi.fn(), reset: vi.fn(), remove: vi.fn() };

beforeEach(() => {
  script.fail = false;
  api.render.mockReset().mockReturnValue('w1');
  api.reset.mockReset();
  api.remove.mockReset();
  window.turnstile = api;
  vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'site-key');
});
afterEach(() => {
  cleanup();
  delete window.turnstile;
  vi.unstubAllEnvs();
});

const props = () => ({ onToken: vi.fn(), onExpire: vi.fn(), resetSignal: 0 });

describe('[RN-17] TurnstileWidget', () => {
  it('[W] renderiza uma vez, entrega o token, reseta a cada sinal e remove ao desmontar', () => {
    const p = props();
    const view = render(<TurnstileWidget {...p} />);
    expect(api.render).toHaveBeenCalledTimes(1);
    expect(api.reset).not.toHaveBeenCalled();
    const options = api.render.mock.calls[0][1] as TurnstileRenderOptions;
    expect(options.sitekey).toBe('site-key');
    act(() => options.callback('t1'));
    expect(p.onToken).toHaveBeenCalledWith('t1');
    act(() => options['expired-callback']());
    act(() => options['error-callback']());
    expect(p.onExpire).toHaveBeenCalledTimes(2);

    view.rerender(<TurnstileWidget {...p} resetSignal={1} />);
    expect(api.reset).toHaveBeenCalledWith('w1');
    expect(api.render).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(api.remove).toHaveBeenCalledWith('w1');
  });

  it('[W] montado depois de um reset anterior, não reseta de novo', () => {
    render(<TurnstileWidget {...props()} resetSignal={3} />);
    expect(api.reset).not.toHaveBeenCalled();
  });

  it('[W] script que não carrega: avisa para recarregar a página', () => {
    script.fail = true;
    render(<TurnstileWidget {...props()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Recarregue a página');
  });
});
