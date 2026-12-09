/**
 * Bounded concurrency queue for route searches. A small Render instance serves a
 * couple of searches at a time; the rest wait rather than thrashing the CPU.
 * Queued requests fail fast with RATE_LIMITED when the queue is full.
 */
export class SearchQueue {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private maxQueueDepth = 32;

  constructor(private readonly concurrency: number) {}

  get pending(): number {
    return this.waiting.length;
  }

  get running(): number {
    return this.active;
  }

  setMaxDepth(depth: number): void {
    this.maxQueueDepth = depth;
  }

  async run<T>(task: () => Promise<T> | T): Promise<T> {
    if (this.active >= this.concurrency && this.waiting.length >= this.maxQueueDepth) {
      const error = new Error('RATE_LIMITED');
      (error as Error & { code?: string }).code = 'RATE_LIMITED';
      throw error;
    }
    if (this.active >= this.concurrency) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiting.shift();
      if (next) next();
    }
  }
}
