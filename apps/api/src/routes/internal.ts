import type { FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { airService } from '../services/air.js';
import { runtime } from '../state.js';
import { getStore } from '../db/store.js';
import { leaveOneOut } from '../engine/validation.js';
import { buildHotspots } from '../admin/hotspots.js';
import { buildEvidence } from '../admin/evidence.js';
import { getInsights } from '../admin/insights.js';
import { defaultRange } from '../admin/aggregate.js';
import { logger } from '../util/logger.js';

function secretMatches(header: string | undefined): boolean {
  if (!env.CRON_SECRET || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(env.CRON_SECRET);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Scheduled work: refresh caches, re-run validation, generate insights for the
 * current top hotspots and prune raw events past the retention window.
 * Protected by X-Cron-Secret, never exposed to the browser.
 */
export async function internalRoutes(app: FastifyInstance): Promise<void> {
  app.post('/internal/refresh', async (request, reply) => {
    if (!secretMatches(request.headers['x-cron-secret'] as string | undefined)) {
      return reply.code(401).send({ error: { code: 'BAD_REQUEST', message: 'Invalid cron secret' } });
    }

    const started = Date.now();
    await airService.refresh().catch((error) => {
      logger.warn({ error: error instanceof Error ? error.message : error }, 'scheduled air refresh failed');
    });

    const validation = leaveOneOut(airService.stations);
    const store = getStore();
    if (validation.nStations >= 3) {
      await store
        .addValidation({
          n_stations: validation.nStations,
          mae: validation.mae,
          rmse: validation.rmse,
          bias: validation.bias,
        })
        .catch(() => undefined);
    }

    await store
      .saveUpstream(
        airService.upstreamStatuses().map((status) => ({
          name: status.name,
          ok: status.status === 'ok',
          detail: status.detail,
        })),
      )
      .catch(() => undefined);

    let insightsGenerated = 0;
    if (runtime.ready) {
      const range = defaultRange();
      const hotspots = await buildHotspots(range, { graph: runtime.graph });
      if (hotspots.cells.length > 0) {
        const events = await store.getEvents({ from: range.from, to: range.to, limit: 20_000 });
        const evidences = hotspots.cells.slice(0, 5).map((cell) =>
          buildEvidence({
            cell: cell.cell,
            lat: cell.lat,
            lon: cell.lon,
            journeys: cell.journeys,
            avgPm25: cell.avgPm25,
            band: cell.band,
            events: events.filter(
              (event) => event.origin_cell === cell.cell || event.dest_cell === cell.cell,
            ),
            graph: runtime.graph,
            transit: runtime.transit,
          }),
        );
        const result = await getInsights(evidences, { generate: true });
        insightsGenerated = result.insights.length;
      }
    }

    const pruned = await store.pruneRaw().catch(() => 0);

    return {
      ok: true,
      ms: Date.now() - started,
      stations: airService.stationCount(),
      validation,
      insightsGenerated,
      pruned,
      ready: runtime.ready,
    };
  });
}
