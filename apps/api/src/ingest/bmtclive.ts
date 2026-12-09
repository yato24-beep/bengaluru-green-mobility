import { env } from '../config/env.js';
import { TtlCache, singleFlight } from '../util/cache.js';
import { logger } from '../util/logger.js';

interface LiveEtaResponse {
  eta?: number | string;
  etaSeconds?: number;
  routes?: Array<{ route?: string; etaSeconds?: number }>;
}

const cache = new TtlCache<Map<string, number>>(45_000, 8);

/**
 * Optional BMTC live ETA for the FIRST boarding only.
 *
 * There is no official public key for this feed; the endpoint shape varies by
 * deployment of the unofficial API. The adapter therefore:
 *  - does nothing when BMTC_LIVE_BASE is unset,
 *  - times out fast, never retries more than the shared client allows,
 *  - fails silently, in which case headway / 2 is used.
 */
export async function fetchLiveWaitByStop(stopCodes: string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (!env.BMTC_LIVE_BASE || stopCodes.length === 0) return result;
  const key = stopCodes.slice(0, 4).join('|');
  const cached = cache.get(key);
  if (cached) return cached;

  return singleFlight(`bmtc:${key}`, async () => {
    const out = new Map<string, number>();
    try {
      for (const stopCode of stopCodes.slice(0, 4)) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        try {
          const response = await fetch(
            `${env.BMTC_LIVE_BASE!.replace(/\/$/, '')}/eta?stop=${encodeURIComponent(stopCode)}`,
            { signal: controller.signal, headers: { accept: 'application/json' } },
          );
          if (!response.ok) continue;
          const payload = (await response.json()) as LiveEtaResponse;
          const seconds =
            typeof payload.etaSeconds === 'number'
              ? payload.etaSeconds
              : typeof payload.eta === 'number'
                ? payload.eta * 60
                : typeof payload.eta === 'string'
                  ? Number(payload.eta) * 60
                  : undefined;
          if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 && seconds < 3600) {
            out.set(stopCode, seconds);
          }
        } finally {
          clearTimeout(timer);
        }
      }
    } catch (error) {
      logger.debug({ error: error instanceof Error ? error.message : error }, 'BMTC live ETA unavailable');
    }
    cache.set(key, out);
    return out;
  });
}
