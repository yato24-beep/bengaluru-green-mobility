import { model } from '../config/model.js';
import { logger } from './logger.js';

export class UpstreamError extends Error {
  constructor(
    public readonly url: string,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
}

const USER_AGENT = 'Zephyr/1.0 (+https://github.com/zephyr; air quality journey planner)';

export interface FetchOptions {
  timeoutMs?: number;
  retries?: number;
  headers?: Record<string, string>;
  method?: 'GET' | 'POST';
  body?: string;
}

function jitter(ms: number): number {
  return ms * (0.5 + Math.random() * 0.5);
}

/**
 * JSON over HTTP with a hard timeout, bounded retries and a stable error shape.
 * Uses the platform fetch (undici in Node) so tests can intercept requests with
 * msw instead of reaching the network.
 */
export async function fetchJson<T>(url: string, options: FetchOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? model.ingest.requestTimeoutMs.value;
  const retries = options.retries ?? 2;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: options.method ?? 'GET',
        body: options.body,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'application/json',
          ...options.headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      if (response.status >= 500 && attempt < retries) {
        lastError = new UpstreamError(url, `HTTP ${response.status}`, response.status);
        await new Promise((r) => setTimeout(r, jitter(300 * (attempt + 1))));
        continue;
      }
      if (response.status >= 400) {
        // Keep the whole provider error body: a 403 usually explains itself there
        // (Google sends status, message and a reason such as SERVICE_DISABLED).
        throw new UpstreamError(
          url,
          `HTTP ${response.status}: ${text.slice(0, 2000)}`,
          response.status,
        );
      }
      if (!text.trim()) throw new UpstreamError(url, 'Empty response body');
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new UpstreamError(url, 'Response was not JSON');
      }
    } catch (error) {
      if (error instanceof UpstreamError && error.status && error.status < 500) throw error;
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, jitter(300 * (attempt + 1))));
      }
    }
  }

  logger.debug({ url, error: lastError?.message }, 'upstream fetch failed');
  throw lastError ?? new UpstreamError(url, 'Unknown fetch failure');
}
