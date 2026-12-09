import { env } from '../config/env.js';
import { model } from '../config/model.js';
import { TtlCache, singleFlight } from '../util/cache.js';
import { breakerFor } from '../util/breaker.js';
import { fetchJson } from '../util/http.js';
import { logger } from '../util/logger.js';
import type { RoadGraph } from '../engine/graph.js';

interface TomTomFlow {
  flowSegmentData?: {
    currentSpeed?: number;
    freeFlowSpeed?: number;
    confidence?: number;
    roadClosure?: boolean;
  };
}

const cache = new TtlCache<Record<string, number> | null>(model.ingest.trafficTtlS.value * 1000, 4);

/**
 * Optional TomTom congestion sampling on major corridors. The sample points come
 * from the real graph (motorway/trunk/primary edges), never hardcoded. Requests
 * are capped hard to stay inside the free tier and reuse the cached result for
 * the traffic TTL; without a key the time-of-day profile is used instead.
 */
export async function fetchCongestion(graph: RoadGraph | null): Promise<Record<string, number> | null> {
  if (!env.TOMTOM_API_KEY || !graph) return null;
  const cached = cache.get('congestion');
  if (cached !== undefined) return cached;

  return singleFlight('traffic:congestion', async () => {
    const breaker = breakerFor('tomtom', 2, 300_000);
    try {
      const result = await breaker.run(async () => {
        const sampleEdges: number[] = [];
        const majors = new Set(['motorway', 'trunk', 'primary']);
        const stride = Math.max(1, Math.floor(graph.edgeCount / 60));
        for (let edge = 0; edge < graph.edgeCount; edge += stride) {
          if (!graph.has(edge, 2)) continue;
          if (!majors.has(graph.classOf(edge))) continue;
          sampleEdges.push(edge);
          if (sampleEdges.length >= 12) break;
        }
        if (sampleEdges.length === 0) return null;

        const ratios: number[] = [];
        for (const edge of sampleEdges) {
          const from = graph.edgeFrom[edge]!;
          const to = graph.edgeTo[edge]!;
          const lat = (graph.lat[from]! + graph.lat[to]!) / 2 / 1e6;
          const lon = (graph.lon[from]! + graph.lon[to]!) / 2 / 1e6;
          const url =
            `https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json` +
            `?key=${encodeURIComponent(env.TOMTOM_API_KEY!)}&point=${lat},${lon}&unit=KMPH`;
          const response = await fetchJson<TomTomFlow>(url, { timeoutMs: 5000, retries: 0 });
          const flow = response.flowSegmentData;
          if (!flow?.currentSpeed || !flow.freeFlowSpeed) continue;
          if (flow.roadClosure) continue;
          if (flow.confidence !== undefined && flow.confidence < 0.5) continue;
          ratios.push(flow.freeFlowSpeed / Math.max(1, flow.currentSpeed));
        }
        if (ratios.length === 0) return null;
        ratios.sort((a, b) => a - b);
        const median = ratios[Math.floor(ratios.length / 2)]!;
        const factor = Math.min(1.6, Math.max(0.7, 1 / Math.max(0.6, median)));
        return {
          motorway: factor,
          trunk: factor,
          primary: factor,
          secondary: 1,
          tertiary: 1,
        } as Record<string, number>;
      });
      cache.set('congestion', result);
      return result;
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.message : error }, 'traffic sampling failed');
      cache.set('congestion', null);
      return null;
    }
  });
}
