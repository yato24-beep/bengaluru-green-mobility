import { LRUCache } from 'lru-cache';

interface Stats {
  hits: number;
  misses: number;
}

/**
 * TTL cache with hit/miss stats. Also the home of the request coalescing used by
 * the ingest adapters, so a burst of route requests triggers one upstream call.
 */
export class TtlCache<T> {
  private readonly cache: LRUCache<string, { value: T; expiresAt: number }>;
  private readonly stats: Stats = { hits: 0, misses: 0 };

  constructor(
    private readonly ttlMs: number,
    max = 500,
  ) {
    this.cache = new LRUCache({ max, ttlAutopurge: false });
  }

  get(key: string): T | undefined {
    const entry = this.cache.get(key);
    if (!entry) {
      this.stats.misses += 1;
      return undefined;
    }
    if (entry.expiresAt < Date.now()) {
      this.cache.delete(key);
      this.stats.misses += 1;
      return undefined;
    }
    this.stats.hits += 1;
    return entry.value;
  }

  set(key: string, value: T, ttlMs = this.ttlMs): void {
    this.cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  /** Returns a value even if stale; used by stale-while-revalidate. */
  peek(key: string): { value: T; ageMs: number; stale: boolean } | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    return { value: entry.value, ageMs: Date.now() - (entry.expiresAt - this.ttlMs), stale: entry.expiresAt < Date.now() };
  }

  delete(key: string): void {
    this.cache.delete(key);
  }

  clear(): void {
    this.cache.clear();
  }

  get size(): number {
    return this.cache.size;
  }

  get hitRate(): number {
    const total = this.stats.hits + this.stats.misses;
    return total === 0 ? 0 : this.stats.hits / total;
  }
}

const inflight = new Map<string, Promise<unknown>>();

/** Coalesce concurrent identical loads into one promise. */
export async function singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = fn().finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, promise);
  return promise;
}

export function inflightCount(): number {
  return inflight.size;
}
