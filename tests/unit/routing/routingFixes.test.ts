import { describe, expect, it } from 'vitest';
import { hydrateBundle, type DirectionsProvider, type SerializedTransitBundle } from '../../../packages/routing/graph/bundle.types';
import { createFakeSerializedBundle, createFakeTransitBundle, createMockDirectionsProvider } from '../../../packages/routing/graph/fakeNetwork';
import type { ApiError, PlanRequest, PlannedRoute } from '../../../packages/routing/graph/tempTypes';
import { planRoutes } from '../../../packages/routing/search/planRoutes';
import { runTransitSearch } from '../../../packages/routing/search/multiLabelSearch';

function isApiError(res: PlannedRoute[] | ApiError): res is ApiError {
  return !Array.isArray(res);
}

describe('Routing fixes 1-5 (TDD failing tests first)', () => {
  it('1. prevents consecutive walking (access -> transfer -> egress) from bypassing maxWalkMeters', async () => {
    // Origin at (12.9700, 77.5700), Stop 0 ~900m east, Stop 1 ~900m further east, Dest ~900m further east
    // Direct walk is ~2700m (> 1000m limit). Must NOT chain walks through stops.
    const raw: SerializedTransitBundle = {
      manifest: {
        feedVersion: 'test-no-chain-walk',
        generatedAt: '2026-12-05T00:00:00Z',
        agencies: [],
        counts: { stops: 2, connections: 0, transfers: 1, routes: 0, trips: 0, services: 0 },
      },
      stops: [
        { id: 0, gtfsStopId: 'S0', name: 'Stop 0', lat: 12.97, lon: 77.577, modes: ['bus'] },
        { id: 1, gtfsStopId: 'S1', name: 'Stop 1', lat: 12.97, lon: 77.584, modes: ['bus'] },
      ],
      connections: {
        fromStop: [],
        toStop: [],
        depSec: [],
        arrSec: [],
        tripIdx: [],
        routeIdx: [],
        serviceIdx: [],
        mode: [],
        distanceMeters: [],
        isFrequencyEstimate: [],
      },
      transfers: [
        { fromStop: 0, toStop: 1, distanceMeters: 800, walkSeconds: 640, bufferSeconds: 180 },
      ],
      services: [],
      routes: [],
      trips: [],
      shapes: {},
    };

    const bundle = hydrateBundle(raw);
    const directions = createMockDirectionsProvider(1.0);
    const req: PlanRequest = {
      origin: { lat: 12.97, lon: 77.57, label: 'Origin' },
      destination: { lat: 12.97, lon: 77.591, label: 'Dest' },
      departAt: '2026-12-07T08:00:00+05:30',
      maxWalkMeters: 1000,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus'],
      preference: 0.5,
    };

    const res = await planRoutes(req, { bundle, directionsProvider: directions });
    // Should return NO_SCHEDULED_ROUTE, NOT a walk-only route chained through S0 -> S1
    expect(isApiError(res)).toBe(true);
  });

  it('2. merges consecutive connections on the same tripId into one leg', async () => {
    const bundle = createFakeTransitBundle();
    const directions = createMockDirectionsProvider();
    const res = await planRoutes(
      {
        origin: { lat: 12.9756, lon: 77.5728, label: 'Majestic Metro' },
        destination: { lat: 12.9784, lon: 77.6387, label: 'Indiranagar Metro' },
        departAt: '2026-12-07T08:00:00+05:30',
        maxWalkMeters: 1500,
        maxTransfers: 3,
        enabledModes: ['walk', 'metro'],
        preference: 0.5,
      },
      { bundle, directionsProvider: directions }
    );

    expect(isApiError(res)).toBe(false);
    if (isApiError(res)) return;

    const metroRoute = res.find((r) => r.legs.some((l) => l.mode === 'metro'))!;
    const metroLegs = metroRoute.legs.filter((l) => l.mode === 'metro');
    // T4 has 2 connections (1->2 and 2->3), should be merged into 1 leg
    expect(metroLegs).toHaveLength(1);
    expect(metroLegs[0]!.distanceMeters).toBe(7300);
    expect(metroLegs[0]!.geometry.length).toBeGreaterThanOrEqual(3);
  });

  it('3. worker returns BUNDLE_NOT_LOADED error if no bundle loaded and uses injected directions', async () => {
    const workerMod = await import('../../../packages/routing/search/routing.worker');
    const createHandler = (workerMod as unknown as {
      createRoutingWorkerHandler?: (dir: DirectionsProvider) => (msg: unknown) => Promise<unknown>;
    }).createRoutingWorkerHandler;

    expect(createHandler).toBeDefined();
    if (!createHandler) return;

    let customCalled = false;
    const customDirections: DirectionsProvider = {
      async getDirections(req) {
        customCalled = true;
        return createMockDirectionsProvider().getDirections(req);
      },
    };

    const handler = createHandler(customDirections);
    const noBundleRes = (await handler({
      type: 'PLAN_ROUTES',
      id: '1',
      request: {
        origin: { lat: 12.9767, lon: 77.5713, label: 'Majestic' },
        destination: { lat: 12.961, lon: 77.6387, label: 'Domlur' },
        departAt: '2026-12-07T08:00:00+05:30',
        maxWalkMeters: 1500,
        maxTransfers: 3,
        enabledModes: ['cab'],
        preference: 0.5,
      },
    })) as { type: string; result: PlannedRoute[] | ApiError };

    expect(isApiError(noBundleRes.result)).toBe(true);
    if (isApiError(noBundleRes.result)) {
      expect(noBundleRes.result.code).toBe('BUNDLE_NOT_LOADED');
    }

    // Explicit demo mode
    await handler({ type: 'INIT_DEMO_BUNDLE' });
    await handler({
      type: 'PLAN_ROUTES',
      id: '2',
      request: {
        origin: { lat: 12.9767, lon: 77.5713, label: 'Majestic' },
        destination: { lat: 12.961, lon: 77.6387, label: 'Domlur' },
        departAt: '2026-12-07T08:00:00+05:30',
        maxWalkMeters: 1500,
        maxTransfers: 3,
        enabledModes: ['cab'],
        preference: 0.5,
      },
    });
    expect(customCalled).toBe(true);
  });

  it('4. considers only earliest useful departure per route/direction while allowing current trip to continue', async () => {
    const raw = createFakeSerializedBundle();
    // Add 8 extra departures on route 0 from Stop 0 -> Stop 4 at 08:05, 08:10, ..., 08:40
    for (let i = 0; i < 8; i++) {
      const tIdx = 20 + i;
      raw.trips.push({ tripIdx: tIdx, gtfsTripId: `EXTRA_${i}`, routeIdx: 0, serviceIdx: 2 });
      raw.connections.fromStop.push(0);
      raw.connections.toStop.push(4);
      raw.connections.depSec.push(8 * 3600 + (i + 1) * 300);
      raw.connections.arrSec.push(8 * 3600 + (i + 1) * 300 + 1500);
      raw.connections.tripIdx.push(tIdx);
      raw.connections.routeIdx.push(0);
      raw.connections.serviceIdx.push(2);
      raw.connections.mode.push(0);
      raw.connections.distanceMeters.push(8500);
      raw.connections.isFrequencyEstimate.push(0);
    }
    const extBundle = hydrateBundle(raw);
    const res = await runTransitSearch(
      {
        origin: { lat: 12.9767, lon: 77.5713, label: 'Majestic' },
        destination: { lat: 12.961, lon: 77.6387, label: 'Domlur' },
        departAt: '2026-12-07T07:50:00+05:30',
        maxWalkMeters: 1500,
        maxTransfers: 3,
        enabledModes: ['walk', 'bus'],
        preference: 0.5,
      },
      extBundle,
      createMockDirectionsProvider()
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Despite 10 departures on route 0 from Stop 0 -> Stop 4, expansions stay small (< 12)
    expect(res.expansions).toBeLessThan(12);
    expect(res.candidates.length).toBeGreaterThan(0);
  });

  it('5. returns road and completed routes with a warning when search cap is hit', async () => {
    const bundle = createFakeTransitBundle();
    const directions = createMockDirectionsProvider();
    const res = await planRoutes(
      {
        origin: { lat: 12.9767, lon: 77.5713, label: 'Majestic' },
        destination: { lat: 12.961, lon: 77.6387, label: 'Domlur' },
        departAt: '2026-12-07T07:50:00+05:30',
        maxWalkMeters: 1500,
        maxTransfers: 3,
        enabledModes: ['walk', 'bus', 'cab'],
        preference: 0.5,
      },
      { bundle, directionsProvider: directions, maxExpansionsOverride: 1 } as never
    );

    expect(isApiError(res)).toBe(false);
    if (isApiError(res)) return;
    expect(res.some((r) => r.legs.some((l) => l.mode === 'cab'))).toBe(true);
    expect(res[0]!.assumptions.some((a) => a.toLowerCase().includes('expansion cap'))).toBe(true);
  });
});
