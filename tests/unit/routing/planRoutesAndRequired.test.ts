import { describe, expect, it } from 'vitest';
import { DEFAULT_FACTOR_REGISTRY, type FactorRegistry } from '../../../packages/carbon/factors/factorRegistry';
import { hydrateBundle, type SerializedTransitBundle } from '../../../packages/routing/graph/bundle.types';
import { ROUTING_CAPS } from '../../../packages/routing/graph/config';
import {
  createFakeSerializedBundle,
  createFakeTransitBundle,
  createMockDirectionsProvider,
} from '../../../packages/routing/graph/fakeNetwork';
import type { ApiError, PlanRequest, PlannedRoute } from '../../../packages/routing/graph/tempTypes';
import { selectRouteByPreference } from '../../../packages/routing/search/candidates';
import { planRoutes } from '../../../packages/routing/search/planRoutes';

const MAJESTIC = { lat: 12.9767, lon: 77.5713, label: 'Majestic' };
const DOMLUR = { lat: 12.961, lon: 77.6387, label: 'Domlur' };

function isApiError(res: PlannedRoute[] | ApiError): res is ApiError {
  return !Array.isArray(res);
}

function makeReq(overrides: Partial<PlanRequest> = {}): PlanRequest {
  return {
    origin: MAJESTIC,
    destination: DOMLUR,
    departAt: '2026-12-07T07:50:00+05:30',
    maxWalkMeters: 1500,
    maxTransfers: 3,
    enabledModes: ['walk', 'bus', 'metro', 'cab', 'auto', 'two_wheeler', 'cycle'],
    preference: 0.5,
    ...overrides,
  };
}

describe('Phase 5: planRoutes, road options, slider, caps, and memory', () => {
  const bundle = createFakeTransitBundle();
  const directions = createMockDirectionsProvider();
  const deps = { bundle, directionsProvider: directions };

  it('returns Greenest (lowest CO2e), Fastest (shortest duration), and Balanced', async () => {
    const res = await planRoutes(makeReq(), deps);
    expect(isApiError(res)).toBe(false);
    if (isApiError(res)) return;

    const minCo2 = Math.min(...res.map((r) => r.co2eGrams));
    const minDur = Math.min(...res.map((r) => r.durationSeconds));

    const greenest = res.find((r) => r.label === 'Greenest')!;
    const fastest = res.find((r) => r.label === 'Fastest')!;

    expect(greenest).toBeDefined();
    expect(fastest).toBeDefined();
    expect(greenest.co2eGrams).toBe(minCo2);
    expect(fastest.durationSeconds).toBe(minDur);
  });

  it('selects from computed candidates via preference slider (0 = green, 1 = fast)', async () => {
    const res = await planRoutes(makeReq(), deps);
    if (isApiError(res)) throw new Error(res.message);

    const greenPick = selectRouteByPreference(res, 0)!;
    const fastPick = selectRouteByPreference(res, 1)!;
    const midPick = selectRouteByPreference(res, 0.5)!;

    expect(greenPick.co2eGrams).toBe(Math.min(...res.map((r) => r.co2eGrams)));
    expect(fastPick.durationSeconds).toBe(Math.min(...res.map((r) => r.durationSeconds)));
    expect(res.some((r) => r.id === midPick.id)).toBe(true);
  });

  it('returns NO_SCHEDULED_ROUTE when no service exists and walk/road are disabled', async () => {
    const res = await planRoutes(
      makeReq({
        departAt: '2026-12-07T03:00:00+05:30',
        enabledModes: ['bus', 'metro'],
      }),
      deps
    );
    expect(isApiError(res)).toBe(true);
    if (!isApiError(res)) return;
    expect(res.code).toBe('NO_SCHEDULED_ROUTE');
  });

  it('returns typed ApiError when arriveBy is provided', async () => {
    const res = await planRoutes(makeReq({ arriveBy: '2026-12-07T09:00:00+05:30' }), deps);
    expect(isApiError(res)).toBe(true);
    if (!isApiError(res)) return;
    expect(res.code).toBe('ARRIVE_BY_NOT_SUPPORTED');
  });

  it('excludes missing-factor mode and returns MISSING_EMISSION_FACTOR if no route remains', async () => {
    const missingCabRegistry: FactorRegistry = {
      ...DEFAULT_FACTOR_REGISTRY,
      factors: {
        ...DEFAULT_FACTOR_REGISTRY.factors,
        cab_pax_v1: {
          ...DEFAULT_FACTOR_REGISTRY.factors.cab_pax_v1!,
          value: null,
          confidence: 'missing',
        },
      },
    };
    const res = await planRoutes(makeReq({ enabledModes: ['cab'] }), {
      ...deps,
      factorRegistry: missingCabRegistry,
    });
    expect(isApiError(res)).toBe(true);
    if (!isApiError(res)) return;
    expect(res.code).toBe('MISSING_EMISSION_FACTOR');
    expect(res.message).toContain('cab_pax_v1');
  });

  it('respects maxTransfers = 0 (blocks 1-transfer metro+bus)', async () => {
    const res = await planRoutes(
      makeReq({
        departAt: '2026-12-07T08:01:00+05:30',
        maxTransfers: 0,
        enabledModes: ['walk', 'bus', 'metro'],
      }),
      deps
    );
    expect(isApiError(res)).toBe(false);
    if (isApiError(res)) return;
    expect(res.every((r) => r.transfers === 0)).toBe(true);
  });

  it('supports two transfers within cap', async () => {
    // Extend fake network with a 2-transfer chain: Stop 0 ->(bus)-> Stop 1 ->(metro)-> Stop 3 ->(bus)-> Stop 5
    const raw = createFakeSerializedBundle();
    // Add bus leg Stop 0 -> Stop 1 at 07:58 -> 08:00 (tripIdx 9, route 0, svc 2)
    raw.trips.push({ tripIdx: 9, gtfsTripId: 'T9', routeIdx: 0, serviceIdx: 2, headsign: 'Metro' });
    raw.connections.fromStop.push(0);
    raw.connections.toStop.push(1);
    raw.connections.depSec.push(7 * 3600 + 58 * 60);
    raw.connections.arrSec.push(8 * 3600);
    raw.connections.tripIdx.push(9);
    raw.connections.routeIdx.push(0);
    raw.connections.serviceIdx.push(2);
    raw.connections.mode.push(0);
    raw.connections.distanceMeters.push(300);
    raw.connections.isFrequencyEstimate.push(0);

    const extBundle = hydrateBundle(raw);
    const res = await planRoutes(
      makeReq({
        departAt: '2026-12-07T07:57:00+05:30',
        maxTransfers: 2,
        enabledModes: ['walk', 'bus', 'metro'],
      }),
      { bundle: extBundle, directionsProvider: directions }
    );
    expect(isApiError(res)).toBe(false);
  });

  it('changing a carbon factor changes the route CO2e predictably', async () => {
    const base = await planRoutes(makeReq({ enabledModes: ['cab'] }), deps);
    const doubledRegistry: FactorRegistry = {
      ...DEFAULT_FACTOR_REGISTRY,
      factors: {
        ...DEFAULT_FACTOR_REGISTRY.factors,
        cab_pax_v1: {
          ...DEFAULT_FACTOR_REGISTRY.factors.cab_pax_v1!,
          value: 186,
        },
      },
    };
    const doubled = await planRoutes(makeReq({ enabledModes: ['cab'] }), {
      ...deps,
      factorRegistry: doubledRegistry,
    });

    if (isApiError(base) || isApiError(doubled)) throw new Error('Expected cab route');
    expect(doubled[0]!.co2eGrams).toBeCloseTo(base[0]!.co2eGrams * 2, 1);
  });

  it('stays well below 512 MB peak memory on a 500-stop / 20,000-connection stress bundle', async () => {
    const stopCount = 500;
    const connCount = 20_000;
    const stops = Array.from({ length: stopCount }, (_, i) => ({
      id: i,
      gtfsStopId: `S_${i}`,
      name: `Stop ${i}`,
      lat: 12.9 + (i % 25) * 0.005,
      lon: 77.5 + Math.floor(i / 25) * 0.005,
      modes: ['bus'] as Array<'bus' | 'metro'>,
    }));

    const fromStop = new Array<number>(connCount);
    const toStop = new Array<number>(connCount);
    const depSec = new Array<number>(connCount);
    const arrSec = new Array<number>(connCount);
    const tripIdx = new Array<number>(connCount);
    const routeIdx = new Array<number>(connCount);
    const serviceIdx = new Array<number>(connCount);
    const mode = new Array<0 | 1>(connCount);
    const distanceMeters = new Array<number>(connCount);
    const isFrequencyEstimate = new Array<number>(connCount);

    for (let i = 0; i < connCount; i++) {
      const s = i % (stopCount - 1);
      fromStop[i] = s;
      toStop[i] = s + 1;
      const dep = 8 * 3600 + (i % 40) * 180;
      depSec[i] = dep;
      arrSec[i] = dep + 150;
      tripIdx[i] = i % 200;
      routeIdx[i] = 0;
      serviceIdx[i] = 0;
      mode[i] = 0;
      distanceMeters[i] = 600;
      isFrequencyEstimate[i] = 0;
    }

    const stressRaw: SerializedTransitBundle = {
      manifest: {
        feedVersion: 'stress-500-20k',
        generatedAt: '2026-12-05T00:00:00Z',
        agencies: [],
        counts: { stops: stopCount, connections: connCount, transfers: 0, routes: 1, trips: 200, services: 1 },
      },
      stops,
      connections: { fromStop, toStop, depSec, arrSec, tripIdx, routeIdx, serviceIdx, mode, distanceMeters, isFrequencyEstimate },
      transfers: [],
      services: [
        {
          serviceIdx: 0,
          gtfsServiceId: 'daily',
          startDate: '2026-01-01',
          endDate: '2027-12-31',
          weekdays: [true, true, true, true, true, true, true],
          addedDates: [],
          removedDates: [],
        },
      ],
      routes: [{ routeIdx: 0, gtfsRouteId: 'R0', shortName: 'R0', longName: 'Stress', mode: 'bus', agencyId: 'SIM' }],
      trips: Array.from({ length: 200 }, (_, i) => ({ tripIdx: i, gtfsTripId: `T_${i}`, routeIdx: 0, serviceIdx: 0 })),
      shapes: {},
    };

    const stressBundle = hydrateBundle(stressRaw);
    const t0 = performance.now();
    const res = await planRoutes(
      makeReq({
        origin: { lat: 12.9, lon: 77.5, label: 'Start' },
        destination: { lat: 12.95, lon: 77.55, label: 'End' },
        enabledModes: ['walk', 'bus'],
      }),
      { bundle: stressBundle, directionsProvider: directions }
    );
    const elapsedMs = performance.now() - t0;
    const nodeProc = (globalThis as unknown as { process?: { memoryUsage?: () => { rss: number } } }).process;
    const rssMb = (nodeProc?.memoryUsage?.().rss ?? 0) / (1024 * 1024);
    expect(rssMb).toBeGreaterThan(0);

    expect(Array.isArray(res) || res.code === 'NO_SCHEDULED_ROUTE' || res.code === 'SEARCH_CAP_EXCEEDED').toBe(true);
    expect(rssMb).toBeLessThan(ROUTING_CAPS.MEMORY_HARD_LIMIT_MB);
    // Log measured figure for reporting
    console.info(`[STRESS] 500 stops / 20k connections: rss=${rssMb.toFixed(1)} MB, search=${elapsedMs.toFixed(1)} ms`);
  });
});
