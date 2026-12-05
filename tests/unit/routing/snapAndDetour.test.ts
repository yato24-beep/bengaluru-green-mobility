import { describe, expect, it } from 'vitest';
import type { StopRecord } from '../../../packages/routing/graph/bundle.types';
import { createMockDirectionsProvider } from '../../../packages/routing/graph/fakeNetwork';
import { snapStopsWithinWalkLimit } from '../../../packages/routing/geometry/snap';
import { filterParetoCandidates, labelAndFormatRoutes, type RawRouteCandidate } from '../../../packages/routing/search/candidates';
import { parseKolkataTime } from '../../../packages/routing/search/calendarWindow';

describe('Per-mode snapping, detour rule, and cross-platform ZIP (TDD failing tests)', () => {
  it('1. reserves metro stations even when 8 bus stops are closer to origin', async () => {
    const origin = { lat: 12.9767, lon: 77.5713 };
    const stops: StopRecord[] = [];
    // 8 very close bus platforms (all ~50-120m away)
    for (let i = 0; i < 8; i++) {
      stops.push({
        id: i,
        gtfsStopId: `BUS_${i}`,
        name: i < 4 ? 'Majestic Platform' : `Bus Stop ${i}`,
        lat: 12.9767 + i * 0.0001,
        lon: 77.5713 + i * 0.0001,
        modes: ['bus'],
      });
    }
    // 1 metro station 300m away
    stops.push({
      id: 8,
      gtfsStopId: 'METRO_0',
      name: 'Majestic Metro',
      lat: 12.9756,
      lon: 77.5738,
      modes: ['metro'],
    });

    const snapped = await snapStopsWithinWalkLimit(
      origin,
      stops,
      new Set(['walk', 'bus', 'metro']),
      1500,
      createMockDirectionsProvider()
    );

    expect(snapped.some((s) => s.stop.modes.includes('metro'))).toBe(true);
  });

  it('4. drops absurd detour routes (e.g. 95 min to save 5g vs 15 min) while keeping labels truthful', () => {
    const timeCtx = parseKolkataTime('2026-12-07T08:30:00+05:30')!;
    const fastMetro: RawRouteCandidate = {
      durationSeconds: 15 * 60, // 15 min
      co2eGrams: 120,
      transfers: 0,
      walkMeters: 400,
      distanceMeters: 4000,
      hasFrequencyEstimate: false,
      hasRoutedEstimate: false,
      hasScheduled: true,
      steps: [],
    };
    const absurdBus: RawRouteCandidate = {
      durationSeconds: 95 * 60, // 95 min (> 2.5x fastest AND > 30 min slower)
      co2eGrams: 115, // saves only 5g!
      transfers: 1,
      walkMeters: 300,
      distanceMeters: 5000,
      hasFrequencyEstimate: false,
      hasRoutedEstimate: false,
      hasScheduled: true,
      steps: [],
    };

    const pareto = filterParetoCandidates([fastMetro, absurdBus]);
    const routes = labelAndFormatRoutes(pareto, timeCtx, timeCtx.secOfDay, 'test', []);

    expect(routes).toHaveLength(1);
    expect(routes[0]!.durationSeconds).toBe(15 * 60);
    expect(routes[0]!.label).toBe('Greenest');
  });
});
