'use client';

// Único ponto do site que carrega script de terceiros, e só em /agendar (spec 10.7).
// Costura de teste: o Vitest troca este módulo por vi.mock; o Playwright intercepta
// TURNSTILE_SCRIPT_URL (e2e/support/turnstile.ts) e define um `window.turnstile` falso.
import { useEffect, useRef, useState } from 'react';
import Script from 'next/script';

export const TURNSTILE_SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export const TURNSTILE_LABEL = 'Verificação anti-robô';

const LOAD_FAILED = 'Não foi possível carregar a verificação anti-robô. Recarregue a página.';

export interface TurnstileRenderOptions {
  sitekey: string; // NEXT_PUBLIC_TURNSTILE_SITE_KEY
  size?: 'flexible';
  callback: (token: string) => void;
  'expired-callback': () => void;
  'error-callback': () => void;
}

/** O pedaço de `window.turnstile` que o widget usa (renderização explícita). */
export interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export interface TurnstileWidgetProps {
  /** Token novo, de uso único. */
  onToken: (token: string) => void;
  /** O token atual deixou de valer (expirou ou o widget deu erro). */
  onExpire: () => void;
  /** Começa em 0; cada incremento descarta o token usado e pede outro. */
  resetSignal: number;
}

export function TurnstileWidget({ onToken, onExpire, resetSignal }: TurnstileWidgetProps) {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [script, setScript] = useState<'loading' | 'ready' | 'failed'>('loading');
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const seenSignal = useRef(resetSignal);
  // O widget é renderizado uma vez só: os callbacks atuais são lidos por ref.
  const handlers = useRef({ onToken, onExpire });
  useEffect(() => {
    handlers.current = { onToken, onExpire };
  });

  useEffect(() => {
    const api = window.turnstile;
    if (script !== 'ready' || !siteKey || !api || !container.current) return;
    const id = api.render(container.current, {
      sitekey: siteKey,
      size: 'flexible',
      callback: (token) => handlers.current.onToken(token),
      'expired-callback': () => handlers.current.onExpire(),
      'error-callback': () => handlers.current.onExpire(),
    });
    widgetId.current = id;
    return () => {
      widgetId.current = null;
      api.remove(id);
    };
  }, [script, siteKey]);

  useEffect(() => {
    if (seenSignal.current === resetSignal) return;
    seenSignal.current = resetSignal;
    if (widgetId.current) window.turnstile?.reset(widgetId.current);
  }, [resetSignal]);

  return (
    <div role="group" aria-label={TURNSTILE_LABEL}>
      <Script
        src={TURNSTILE_SCRIPT_URL}
        strategy="afterInteractive"
        onReady={() => setScript('ready')}
        onError={() => setScript('failed')}
      />
      <div ref={container} className="min-h-16" />
      {(script === 'failed' || !siteKey) && (
        <p role="alert" className="text-sm text-destructive">
          {LOAD_FAILED}
        </p>
      )}
    </div>
  );
}
