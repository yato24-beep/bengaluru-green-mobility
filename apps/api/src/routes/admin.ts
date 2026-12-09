import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AdminLoginSchema,
  type AdminSummary,
  type AdminToken,
  type GapsResponse,
  type HotspotsResponse,
  type InsightsResponse,
  type MonitoringGapsResponse,
  type PatternsResponse,
  type SystemInfo,
} from '@zephyr/shared';
import { model } from '../config/model.js';
import { checkCredentials, loginAllowed, recordLoginAttempt, signAdminToken, verifyAdminToken } from '../admin/auth.js';
import { buildSummary, defaultRange, round, type Range } from '../admin/aggregate.js';
import { buildHotspots } from '../admin/hotspots.js';
import { buildMonitoringGaps, buildPatterns, buildTransitGaps } from '../admin/gaps.js';
import { buildEvidence } from '../admin/evidence.js';
import { getInsights } from '../admin/insights.js';
import { airService } from '../services/air.js';
import { getStore, type TripEventRow } from '../db/store.js';
import { latencyPercentiles, runtime, llmBudgetLeft } from '../state.js';
import { sendProblem, ApiProblem } from '../util/problem.js';
import { TtlCache } from '../util/cache.js';
import { logger } from '../util/logger.js';

const RangeQuery = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  band: z.string().optional(),
  mode: z.enum(['walk', 'bus', 'metro', 'car']).optional(),
});

const refreshLimiter = new TtlCache<number>(3600_000, 4);
const insightsCache = new TtlCache<InsightsResponse>(15 * 60_000, 8);

/**
 * A city dashboard flags what needs attention, so "Good" areas get no card. The CPCB
 * Moderate floor (PM2.5 > 60) would empty the panel here: the modelled city field sits
 * at 27-46 µg/m³. "Satisfactory or worse" is the floor that is both above the WHO
 * 24-hour guideline (15 µg/m³) and still leaves cards with an action to check.
 */
const NEEDS_ATTENTION = new Set(['Satisfactory', 'Moderate', 'Poor', 'Very Poor', 'Severe']);
const BAND_ORDER = ['Good', 'Satisfactory', 'Moderate', 'Poor', 'Very Poor', 'Severe'];

/** Day-granular cache key: the browser sends new timestamps on each mount. */
function insightsKey(range: Range): string {
  return `${range.from.slice(0, 10)}|${range.to.slice(0, 10)}`;
}

async function buildInsights(range: Range, limit: number, generate: boolean): Promise<InsightsResponse> {
  const hotspots = await buildHotspots(range, { graph: runtime.graph });
  // Worst air first, then the busiest: the top of the list is what to fix first.
  const cells = hotspots.cells
    .filter((cell) => NEEDS_ATTENTION.has(cell.band))
    .sort(
      (a, b) =>
        BAND_ORDER.indexOf(b.band) - BAND_ORDER.indexOf(a.band) || b.journeys - a.journeys,
    )
    .slice(0, limit);
  if (cells.length === 0) {
    return { insights: [], generated: false, llmBudgetLeft: llmBudgetLeft() };
  }

  const store = getStore();
  const events: TripEventRow[] = await store.getEvents({ from: range.from, to: range.to, limit: 20_000 });
  const evidences = cells.map((cell) =>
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
  const result = await getInsights(evidences, { generate });
  return {
    insights: result.insights,
    generated: result.generated,
    llmBudgetLeft: llmBudgetLeft(),
  };
}

/**
 * Precompute the default-range cards after boot so the first open of the tab shows
 * them at once. Without this the panel was blank until someone pressed Refresh.
 */
export async function primeInsights(): Promise<void> {
  if (!runtime.ready || !runtime.graph) return;
  const range = defaultRange();
  const key = insightsKey(range);
  if (insightsCache.get(key)) return;
  const started = Date.now();
  const response = await buildInsights(range, 12, false);
  insightsCache.set(key, response);
  logger.info({ cards: response.insights.length, ms: Date.now() - started }, 'insights precomputed');
}

async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    reply.code(401).send({ error: { code: 'BAD_REQUEST', message: 'Admin sign-in required' } });
    return false;
  }
  const claims = await verifyAdminToken(header.slice(7));
  if (!claims) {
    reply.code(401).send({ error: { code: 'BAD_REQUEST', message: 'Admin session expired' } });
    return false;
  }
  return true;
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/admin/login', async (request, reply) => {
    const ip = request.ip;
    if (!loginAllowed(ip)) {
      return sendProblem(reply, new ApiProblem('RATE_LIMITED', 'Too many sign-in attempts.', 'Try again in 15 minutes.'));
    }
    const parsed = AdminLoginSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'Username and password are required'));
    recordLoginAttempt(ip);
    const ok = await checkCredentials(parsed.data.username, parsed.data.password);
    if (!ok) {
      // Uniform delay keeps the failure path from leaking timing information.
      await new Promise((resolve) => setTimeout(resolve, 250));
      return reply.code(401).send({ error: { code: 'BAD_REQUEST', message: 'Incorrect username or password' } });
    }
    const token: AdminToken = { ...(await signAdminToken(parsed.data.username)), username: parsed.data.username };
    return token;
  });

  app.get('/api/admin/summary', async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const parsed = RangeQuery.safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'Invalid range'));
    const range = defaultRange(parsed.data.from, parsed.data.to);
    const summary: AdminSummary = await buildSummary(range);
    return summary;
  });

  app.get('/api/admin/hotspots', async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const parsed = RangeQuery.safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'Invalid range'));
    const range = defaultRange(parsed.data.from, parsed.data.to);
    const hotspots: HotspotsResponse = await buildHotspots(range, {
      band: parsed.data.band,
      mode: parsed.data.mode,
      graph: runtime.graph,
    });
    return hotspots;
  });

  app.get('/api/admin/transit-gaps', async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const parsed = RangeQuery.safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'Invalid range'));
    const range = defaultRange(parsed.data.from, parsed.data.to);
    const gaps: GapsResponse = await buildTransitGaps(range, runtime.graph, runtime.transit);
    return gaps;
  });

  app.get('/api/admin/monitoring-gaps', async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const parsed = RangeQuery.safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'Invalid range'));
    const range = defaultRange(parsed.data.from, parsed.data.to);
    const gaps: MonitoringGapsResponse = await buildMonitoringGaps(range);
    return gaps;
  });

  app.get('/api/admin/patterns', async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const parsed = RangeQuery.safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'Invalid range'));
    const range = defaultRange(parsed.data.from, parsed.data.to);
    const patterns: PatternsResponse = await buildPatterns(range);
    return patterns;
  });

  app.get('/api/admin/insights', async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const parsed = RangeQuery.safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'Invalid range'));
    const range = defaultRange(parsed.data.from, parsed.data.to);
    const cacheKey = insightsKey(range);
    const cached = insightsCache.get(cacheKey);
    if (cached) return cached;

    const response = await buildInsights(range, 12, false);
    insightsCache.set(cacheKey, response);
    return response;
  });

  app.post('/api/admin/insights/refresh', async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const used = refreshLimiter.get('refresh') ?? 0;
    if (used >= model.insights.manualRefreshPerHour.value) {
      return sendProblem(
        reply,
        new ApiProblem('RATE_LIMITED', 'Manual insight refresh limit reached.', 'Try again in an hour.'),
      );
    }
    refreshLimiter.set('refresh', used + 1);
    insightsCache.clear();

    const range = defaultRange();
    const response = await buildInsights(range, 6, true);
    insightsCache.set(insightsKey(range), response);
    return response;
  });

  app.get('/api/admin/export', async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const parsed = z
      .object({
        from: z.string().optional(),
        to: z.string().optional(),
        format: z.enum(['csv', 'geojson']).default('csv'),
      })
      .safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'Invalid export request'));
    const range = defaultRange(parsed.data.from, parsed.data.to);
    const hotspots = await buildHotspots(range, { graph: runtime.graph });

    if (parsed.data.format === 'geojson') {
      const features = hotspots.cells.map((cell) => ({
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: [cell.lon, cell.lat] as [number, number] },
        properties: {
          cell: cell.cell,
          area: cell.area ?? null,
          journeys: cell.journeys,
          avg_pm25: cell.avgPm25,
          burden: cell.burden,
          band: cell.band,
        },
      }));
      reply.header('content-type', 'application/geo+json');
      reply.header('content-disposition', 'attachment; filename="zephyr-hotspots.geojson"');
      return { type: 'FeatureCollection', features };
    }

    const header = 'cell,area,lat,lon,journeys,avg_pm25,burden,band\n';
    const rows = hotspots.cells
      .map(
        (cell) =>
          `${cell.cell},"${(cell.area ?? '').replace(/"/g, '""')}",${cell.lat.toFixed(5)},${cell.lon.toFixed(5)},${cell.journeys},${cell.avgPm25},${cell.burden},"${cell.band}"`,
      )
      .join('\n');
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', 'attachment; filename="zephyr-hotspots.csv"');
    return header + rows;
  });

  app.get('/api/admin/system', async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const latency = latencyPercentiles();
    const system: SystemInfo = {
      uptimeSeconds: Math.round((Date.now() - runtime.startedAt) / 1000),
      version: runtime.version,
      modelVersion: model.version,
      node: process.version,
      rssMb: round(process.memoryUsage().rss / 1_048_576, 0),
      graphLoaded: runtime.ready,
      dataBuild: {
        osm: runtime.graph?.meta.osmTimestamp
          ? new Date(runtime.graph.meta.osmTimestamp * 1000).toISOString()
          : null,
        gtfs: runtime.transit?.meta.gtfsTimestamp
          ? new Date(runtime.transit.meta.gtfsTimestamp * 1000).toISOString()
          : null,
      },
      upstream: airService.upstreamStatuses(),
      cache: { hitRate: 0, entries: airService.stationCount() },
      latency: { p50: latency.p50, p95: latency.p95, samples: latency.samples },
      llmCallsToday: model.insights.dailyLlmBudget.value - llmBudgetLeft(),
      journeysRecorded: await getStore().countEventsToday().catch(() => 0),
    };
    return system;
  });

  app.get('/api/admin/health', async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    logger.debug('admin health check');
    return { ok: true, stations: airService.stationCount(), ready: runtime.ready };
  });
}
