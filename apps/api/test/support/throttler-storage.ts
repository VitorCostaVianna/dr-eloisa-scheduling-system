import type { ThrottlerStorage } from '@nestjs/throttler';
import type { Clock } from '../../src/common/time/clock';

type StorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

interface Entry {
  /** Instante (ms) em que cada acerto contado deixa de valer. */
  hits: number[];
  blockedUntil: number;
}

/**
 * Storage do rate limit que conta o tempo pelo relógio falso (guia §4.3, CA-3.24): o
 * padrão do `@nestjs/throttler` 6.5.0 usa `Date.now()` e timers reais. Mesma semântica:
 * cada acerto vale por `ttl`; passou do limite, bloqueia por `blockDuration`.
 */
export class ClockThrottlerStorage implements ThrottlerStorage {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly clock: Clock) {}

  increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ): Promise<StorageRecord> {
    const now = this.clock.now().getTime();
    const entry = this.entries.get(key) ?? { hits: [], blockedUntil: 0 };
    this.entries.set(key, entry);
    if (entry.blockedUntil !== 0 && entry.blockedUntil <= now) {
      entry.blockedUntil = 0;
      entry.hits = [];
    }
    entry.hits = entry.hits.filter((expiresAt) => expiresAt > now);
    if (entry.blockedUntil === 0) {
      entry.hits.push(now + ttl);
      if (entry.hits.length > limit) entry.blockedUntil = now + blockDuration;
    }
    const secondsUntil = (at: number) =>
      Math.max(0, Math.ceil((at - now) / 1000));
    return Promise.resolve({
      totalHits: entry.hits.length,
      timeToExpire: secondsUntil(entry.hits[0] ?? now),
      isBlocked: entry.blockedUntil !== 0,
      timeToBlockExpire: secondsUntil(entry.blockedUntil),
    });
  }
}
