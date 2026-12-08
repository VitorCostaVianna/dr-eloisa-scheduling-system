'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { PendingCountResponse } from '@sistema-agendamento/shared-types';
import { PENDING_LABELS } from '@/components/pending/pending-texts';
import { apiFetch } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { PENDING_COUNT_CHANGED } from './pending-count-events';

const PENDING_HREF = '/dashboard/pedidos';
const ITEMS = [
  { href: '/dashboard/agenda', label: 'Agenda' },
  { href: PENDING_HREF, label: PENDING_LABELS.navItem },
  { href: '/dashboard/procedimentos', label: 'Procedimentos' },
  { href: '/dashboard/horario', label: 'Horário' },
  { href: '/dashboard/bloqueios', label: 'Bloqueios e feriados' },
] as const;

export interface DashboardNavProps {
  /** Pedidos pendentes abertos no carregamento da página; ausente = não deu para contar. */
  pendingCount?: number;
}

/** Relê a contagem a cada troca de rota e quando uma decisão avisa. */
function usePendingCount(initial: number | undefined, pathname: string): number | undefined {
  const [count, setCount] = useState(initial);
  const [seen, setSeen] = useState(initial);
  if (initial !== seen) {
    setSeen(initial);
    setCount(initial);
  }
  const [changes, setChanges] = useState(0);

  useEffect(() => {
    const onChange = () => setChanges((n) => n + 1);
    window.addEventListener(PENDING_COUNT_CHANGED, onChange);
    return () => window.removeEventListener(PENDING_COUNT_CHANGED, onChange);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await apiFetch('/appointments/pending/count');
        if (!res.ok) return;
        const body = (await res.json()) as PendingCountResponse;
        if (active) setCount(body.count);
      } catch {
        // Sem rede: o número anterior continua; a próxima troca de rota tenta de novo.
      }
    })();
    return () => {
      active = false;
    };
  }, [pathname, changes]);

  return count;
}

export function DashboardNav({ pendingCount }: DashboardNavProps) {
  const pathname = usePathname();
  const count = usePendingCount(pendingCount, pathname);

  return (
    <nav aria-label="Painel" className="flex flex-wrap gap-4 border-b px-6 py-3">
      {ITEMS.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const badge = item.href === PENDING_HREF && count ? count : null;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            aria-label={badge ? PENDING_LABELS.navItemWithCount(badge) : undefined}
            className={cn('text-sm', active ? 'font-semibold underline' : 'text-zinc-600')}
          >
            {item.label}
            {badge && (
              <span className="ml-1 inline-block min-w-5 rounded-full bg-amber-700 px-1.5 text-center text-xs font-semibold text-white">
                {badge}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
