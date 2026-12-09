import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  EDGE_FLAG,
  GeocodeResultSchema,
  RouteRequestSchema,
  type Confidence,
  type ErrorCode,
  type Meta,
  type RouteResponse,
  type StationFeatureCollection,
} from '@zephyr/shared';
import { model, bboxContains, flattenParams, modeMeta } from '../config/model.js';
import { env } from '../config/env.js';
import { airService } from '../services/air.js';
import { planRoutes } from '../engine/search.js';
import { buildCorridor } from '../engine/corridor.js';
import { pm25ToAqi, bandForAqi, aqiBandLabel } from '../engine/aqi.js';
import { runtime, recordLatency } from '../state.js';
import { TtlCache } from '../util/cache.js';
import { cellFor } from '../util/h3.js';
import { logger } from '../util/logger.js';
import { ApiProblem, sendProblem } from '../util/problem.js';
import { geocode, reverseGeocode } from '../services/places.js';
import { localityFor } from '../services/localities.js';
import { leaveOneOut } from '../engine/validation.js';
import { recordRouteEvent } from '../events.js';
import { getStore } from '../db/store.js';

const routeCache = new TtlCache<RouteResponse>(10 * 60_000, 300);

const BboxQuery = z.object({
  bbox: z.string().optional(),
  t: z.string().optional(),
});

const GeocodeQuery = z.object({
  q: z.string().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(10).default(6),
  /** Autocomplete session token, so a keystroke burst is billed as one search. */
  session: z.string().uuid().optional(),
});

function localHour(date: Date): number {
  return Number(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(
      date,
    ),
  );
}

const ATTRIBUTIONS = [
  { name: 'OpenStreetMap', url: 'https://www.openstreetmap.org/copyright', license: 'ODbL 1.0' },
  { name: 'OpenFreeMap / OpenMapTiles', url: 'https://openfreemap.org/', license: 'MIT / CC BY 4.0' },
  { name: 'OpenAQ', url: 'https://openaq.org/', license: 'CC BY 4.0 (station data)' },
  { name: 'CPCB / KSPCB via data.gov.in', url: 'https://data.gov.in/', license: 'Government Open Data License - India' },
  {
    name: 'CPCB stations via XKDR Forum',
    url: 'https://airquality.xkdr.org/',
    license: 'Government Open Data License - India (CPCB source)',
  },
  { name: 'Open-Meteo (CAMS)', url: 'https://open-meteo.com/', license: 'CC BY 4.0' },
  { name: 'Photon (Komoot)', url: 'https://photon.komoot.io/', license: 'ODbL' },
  { name: 'Google Maps Platform', url: 'https://developers.google.com/maps', license: 'Google Maps Platform terms' },
  { name: 'BMTC and BMRCL GTFS', url: 'https://github.com/Vonter/bmtc-gtfs', license: 'Open data' },
  { name: 'TomTom Traffic', url: 'https://developer.tomtom.com/', license: 'TomTom terms' },
];

export async function publicRoutes(app: FastifyInstance): Promise<void> {
  app.get('/healthz', async () => ({ ok: true, uptimeSeconds: Math.round((Date.now() - runtime.startedAt) / 1000) }));

  app.get('/readyz', async (_request, reply) => {
    if (!runtime.ready) {
      return reply.code(503).send({
        ready: false,
        reason: runtime.bootError ?? 'Loading graph',
      });
    }
    return { ready: true, graph: true, transit: runtime.transit !== null };
  });

  app.get('/api/meta', async () => {
    const validation = await getStore().latestValidation().catch(() => null);
    const meta: Meta = {
      modelVersion: model.version,
      dataBuild: {
        osm: runtime.graph?.meta.osmTimestamp
          ? new Date(runtime.graph.meta.osmTimestamp * 1000).toISOString()
          : null,
        gtfs: runtime.transit?.meta.gtfsTimestamp
          ? new Date(runtime.transit.meta.gtfsTimestamp * 1000).toISOString()
          : null,
        builtAt: runtime.graph?.meta.buildDate
          ? new Date(runtime.graph.meta.buildDate * 1000).toISOString()
          : null,
      },
      stationCount: airService.stationCount(),
      upstream: airService.upstreamStatuses(),
      attributions: ATTRIBUTIONS,
      service: {
        name: model.service.name,
        bbox: model.service.bbox,
        center: model.service.center,
      },
      validation: validation
        ? { mae: validation.mae, rmse: validation.rmse, bias: validation.bias, nStations: validation.n_stations }
        : null,
      params: flattenParams(),
      modes: modeMeta,
    };
    return meta;
  });

  app.get('/api/geocode', async (request, reply) => {
    const parsed = GeocodeQuery.safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'Invalid search query'));
    const results = await geocode(parsed.data.q, parsed.data.limit, parsed.data.session);
    return results.map((result) => GeocodeResultSchema.parse(result));
  });

  app.get('/api/reverse', async (request, reply) => {
    const parsed = z
      .object({ lat: z.coerce.number().min(-90).max(90), lon: z.coerce.number().min(-180).max(180) })
      .safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'lat and lon are required'));
    // The offline gazetteer answers instantly and never rate-limits; Photon is only
    // asked when the point has no named neighbourhood (outside the built extract).
    const locality = localityFor(parsed.data.lat, parsed.data.lon);
    if (locality) return { label: locality.name, lat: parsed.data.lat, lon: parsed.data.lon };
    const result = await reverseGeocode(parsed.data.lat, parsed.data.lon);
    if (result) return result;
    return reply.code(404).send({ error: { code: 'NO_WALK_ACCESS', message: 'No place name here' } });
  });

  app.post('/api/route', async (request, reply) => {
    const parsed = RouteRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendProblem(
        reply,
        new ApiProblem('BAD_REQUEST', 'Invalid route request', parsed.error.issues[0]?.message),
      );
    }
    const body = parsed.data;
    const now = new Date();
    let departAt = body.departAt ? new Date(body.departAt) : now;
    if (!Number.isFinite(departAt.getTime()) || departAt < now) departAt = now;
    if (departAt.getTime() > now.getTime() + 24 * 3600_000) {
      departAt = new Date(now.getTime() + 24 * 3600_000);
    }

    if (!bboxContains(body.origin.lat, body.origin.lon)) {
      return sendProblem(
        reply,
        new ApiProblem('OUT_OF_SERVICE_AREA', undefined, 'Origin is outside Bengaluru as covered by Zephyr.'),
      );
    }
    if (!bboxContains(body.destination.lat, body.destination.lon)) {
      return sendProblem(
        reply,
        new ApiProblem('OUT_OF_SERVICE_AREA', undefined, 'Destination is outside Bengaluru as covered by Zephyr.'),
      );
    }

    const started = Date.now();
    const modes = {
      bus: body.modes.includes('bus'),
      metro: body.modes.includes('metro'),
      car: body.modes.includes('car'),
    };
    const cacheKey = `${cellFor(body.origin.lat, body.origin.lon)}|${cellFor(
      body.destination.lat,
      body.destination.lon,
    )}|${body.modes.slice().sort().join(',')}|${Math.floor(departAt.getTime() / (15 * 60_000))}`;
    const cached = routeCache.get(cacheKey);
    if (cached) {
      recordRouteEvent({ origin: body.origin, destination: body.destination, modes: body.modes, status: 'ok', departAt, response: cached });
      return { ...cached, cached: true };
    }

    if (!runtime.ready || !runtime.graph) {
      recordRouteEvent({
        origin: body.origin,
        destination: body.destination,
        modes: body.modes,
        status: 'SERVER_WARMING',
        departAt,
      });
      return sendProblem(reply, new ApiProblem('SERVER_WARMING', undefined, 'Retry in a few seconds.', true));
    }
    if (modes.bus || modes.metro) {
      if (!runtime.transit) {
        return sendProblem(
          reply,
          new ApiProblem('NO_ROUTE_WITH_MODES', 'Transit data is not loaded on this instance.', 'Try Car, or retry later.'),
        );
      }
    }

    try {
      await airService.ensureFresh();
      const grid = airService.fieldFor(departAt);
      if (!grid) {
        return sendProblem(
          reply,
          new ApiProblem('DATA_UNAVAILABLE', undefined, 'No station or regional data inside the staleness window.', true),
        );
      }

      const snapRadius = model.service.snapRadiusM.value;
      const originSnap = runtime.graph.nearestNode(body.origin.lat, body.origin.lon, snapRadius, EDGE_FLAG.WALK);
      if (!originSnap) {
        return sendProblem(
          reply,
          new ApiProblem('NO_WALK_ACCESS', 'No walkable node near the origin.', 'Move the pin closer to a street.'),
        );
      }
      const destinationSnap = runtime.graph.nearestNode(
        body.destination.lat,
        body.destination.lon,
        snapRadius,
        EDGE_FLAG.WALK,
      );
      if (!destinationSnap) {
        return sendProblem(
          reply,
          new ApiProblem('NO_WALK_ACCESS', 'No walkable node near the destination.', 'Move the pin closer to a street.'),
        );
      }

      let originCarNode: number | undefined;
      let destinationCarNode: number | undefined;
      if (modes.car) {
        originCarNode =
          runtime.graph.nearestNode(
            body.origin.lat,
            body.origin.lon,
            model.service.carSnapRadiusM.value,
            EDGE_FLAG.CAR,
          )?.node ?? undefined;
        destinationCarNode =
          runtime.graph.nearestNode(
            body.destination.lat,
            body.destination.lon,
            model.service.carSnapRadiusM.value,
            EDGE_FLAG.CAR,
          )?.node ?? undefined;
        if (originCarNode === undefined) {
          return sendProblem(
            reply,
            new ApiProblem('CAR_NOT_ACCESSIBLE', 'The origin is not reachable by car.', 'Pick a point next to a drivable road.'),
          );
        }
        if (destinationCarNode === undefined) {
          return sendProblem(
            reply,
            new ApiProblem('CAR_NOT_ACCESSIBLE', 'The destination is not reachable by car.', 'Pick a point next to a drivable road.'),
          );
        }
      }

      const corridor = buildCorridor(
        runtime.graph,
        body.origin.lat,
        body.origin.lon,
        body.destination.lat,
        body.destination.lon,
      );

      const result = await runtime.queue.run(() =>
        Promise.resolve(
          planRoutes(
            {
              graph: runtime.graph!,
              transit: runtime.transit,
              grid,
              met: airService.metFor(),
              hour: localHour(departAt),
              departAt,
              modes,
              corridor,
            },
            {
              node: originSnap.node,
              lat: body.origin.lat,
              lon: body.origin.lon,
              label: body.origin.label,
            },
            {
              node: destinationSnap.node,
              lat: body.destination.lat,
              lon: body.destination.lon,
              label: body.destination.label,
            },
            { originNodeCar: originCarNode, destinationNodeCar: destinationCarNode },
          ),
        ),
      );

      if (result.routes.length === 0) {
        recordRouteEvent({
          origin: body.origin,
          destination: body.destination,
          modes: body.modes,
          status: 'NO_ROUTE_WITH_MODES',
          departAt,
        });
        const hint =
          body.modes.length === 0
            ? 'Turn on Bus, Metro or Car to see options.'
            : 'Enable another mode, or move a pin closer to a stop.';
        return sendProblem(reply, new ApiProblem('NO_ROUTE_WITH_MODES', undefined, hint));
      }

      const confidence: Confidence = result.confidence;
      const validation = await getStore().latestValidation().catch(() => null);
      if (validation && validation.mae > 0) {
        // Compare against the WHO 24-hour guideline, not the 800 µg/m³ physical clamp:
        // an error of tens of µg/m³ is material even though it is "small" next to cMax.
        const threshold = model.validation.lowConfidenceMae.value;
        if (validation.mae > threshold) {
          confidence.notes.push(
            `Low confidence: typical station error is about ${validation.mae} µg/m³ (${validation.n_stations} stations), above the ${threshold} µg/m³ guideline.`,
          );
          if (confidence.level === 'high') confidence.level = 'medium';
          else if (confidence.level === 'medium') confidence.level = 'low';
        }
      }

      const response: RouteResponse = {
        routes: result.routes,
        confidence,
        dataAsOf: airService.updatedAtIso(),
        sourceMode: grid.sourceMode,
        fastestMinutes: Math.round(result.fastestMinutes * 10) / 10,
      };

      routeCache.set(cacheKey, response);
      recordLatency(Date.now() - started);
      recordRouteEvent({
        origin: body.origin,
        destination: body.destination,
        modes: body.modes,
        status: 'ok',
        departAt,
        response,
      });

      const budget = model.routing.latencyBudgetMs.value;
      if (Date.now() - started > budget) {
        logger.warn({ ms: Date.now() - started, budget }, 'route over latency budget');
      }
      return response;
    } catch (error) {
      if (error instanceof ApiProblem) return sendProblem(reply, error);
      const code = (error as Error & { code?: string }).code;
      if (code === 'RATE_LIMITED') {
        return sendProblem(reply, new ApiProblem('RATE_LIMITED', undefined, 'Retry shortly.', true));
      }
      logger.error({ error: error instanceof Error ? error.stack : error }, 'route failed');
      const fallbackCode: ErrorCode =
        error instanceof Error && error.message.startsWith('DATA_UNAVAILABLE')
          ? 'DATA_UNAVAILABLE'
          : 'INTERNAL_ERROR';
      return sendProblem(reply, new ApiProblem(fallbackCode, undefined, undefined, true));
    }
  });

  app.get('/api/air/stations', async () => {
    const features: StationFeatureCollection['features'] = airService.stations.map((station) => {
      const aqi = pm25ToAqi(station.pm25);
      return {
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: [station.lon, station.lat] as [number, number] },
        properties: {
          id: station.id,
          name: station.name,
          source: station.source,
          pollutant: 'pm25',
          value: station.pm25,
          unit: 'µg/m³',
          observedAt: station.observedAt,
          aqi,
          band: bandForAqi(aqi),
        },
      };
    });
    return {
      type: 'FeatureCollection' as const,
      features,
      generatedAt: airService.updatedAtIso(),
    };
  });

  app.get('/api/air/field', async (request, reply) => {
    const parsed = BboxQuery.safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'Invalid bbox'));
    const grid = airService.grid;
    if (!grid) {
      return sendProblem(reply, new ApiProblem('DATA_UNAVAILABLE', undefined, 'No air field has been built yet.', true));
    }
    const json = grid.toJSON();
    // Size cap: halve the resolution when the payload would exceed ~20k cells.
    if (json.width * json.height > 20_000) {
      const stride = 2;
      const width = Math.ceil(json.width / stride);
      const height = Math.ceil(json.height / stride);
      const pm25: number[] = [];
      const confidence: number[] = [];
      for (let row = 0; row < json.height; row += stride) {
        for (let col = 0; col < json.width; col += stride) {
          pm25.push(json.pm25[row * json.width + col]!);
          confidence.push(json.confidence[row * json.width + col]!);
        }
      }
      return { ...json, width, height, cellM: json.cellM * stride, pm25, confidence };
    }
    return json;
  });

  app.get('/api/aqi', async (request, reply) => {
    const parsed = z.object({ pm25: z.coerce.number().min(0).max(2000) }).safeParse(request.query);
    if (!parsed.success) return sendProblem(reply, new ApiProblem('BAD_REQUEST', 'pm25 is required'));
    const aqi = pm25ToAqi(parsed.data.pm25);
    return { pm25: parsed.data.pm25, aqi, band: aqiBandLabel(parsed.data.pm25) };
  });

  app.get('/api/validation', async () => {
    const validation = leaveOneOut(airService.stations);
    return validation;
  });

  logger.debug({ photon: env.PHOTON_URL }, 'public routes registered');
}
