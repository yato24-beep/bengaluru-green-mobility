import { logger } from './logger.js';

type BreakerState = 'closed' | 'open' | 'half-open';

const registry = new Map<string, SourceBreaker>();

export class BreakerOpenError extends Error {
  constructor(public readonly source: string) {
    super(`${source} is temporarily unavailable`);
    this.name = 'BreakerOpenError';
  }
}

/**
 * Per-source circuit breaker: after N consecutive failures the source is skipped
 * for a cooldown, then a single probe decides whether it recovers.
 */
export class SourceBreaker {
  private state: BreakerState = 'closed';
  private failures = 0;
  private openedAt = 0;
  private lastError: string | null = null;

  constructor(
    public readonly source: string,
    private readonly threshold = 3,
    private readonly cooldownMs = 60_000,
  ) {}

  get currentState(): BreakerState {
    if (this.state === 'open' && Date.now() - this.openedAt > this.cooldownMs) {
      this.state = 'half-open';
    }
    return this.state;
  }

  get error(): string | null {
    return this.lastError;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const state = this.currentState;
    if (state === 'open') throw new BreakerOpenError(this.source);
    try {
      const result = await fn();
      this.failures = 0;
      this.state = 'closed';
      this.lastError = null;
      return result;
    } catch (error) {
      this.failures += 1;
      this.lastError = error instanceof Error ? error.message : String(error);
      if (this.failures >= this.threshold) {
        this.state = 'open';
        this.openedAt = Date.now();
        logger.warn({ source: this.source, error: this.lastError }, 'circuit opened');
      }
      throw error;
    }
  }
}

export function breakerFor(source: string, threshold = 3, cooldownMs = 60_000): SourceBreaker {
  let breaker = registry.get(source);
  if (!breaker) {
    breaker = new SourceBreaker(source, threshold, cooldownMs);
    registry.set(source, breaker);
  }
  return breaker;
}

export function breakerStates(): Array<{ source: string; state: BreakerState; error: string | null }> {
  return [...registry.values()].map((b) => ({
    source: b.source,
    state: b.currentState,
    error: b.error,
  }));
}
