import { describe, expect, it } from 'vitest';
import { EDGE_FLAG } from '@zephyr/shared';
import { planRoutes } from '../apps/api/dist/engine/search.js';
import { AirGrid } from '../apps/api/dist/engine/grid.js';
import { makeStations, makeTinyGraph, NODE_INDEX } from './fixtures/tiny-graph.js';

const graph = makeTinyGraph();
const grid = AirGrid.build(makeStations(), null);
const departAt = new Date();

function plan(modes: { bus: boolean; metro: boolean; car: boolean }) {
  return planRoutes(
    {
      graph,
      transit: null,
      grid,
      met: { windMs: 1.5, rainMm: 0, humidityPct: 60 },
      hour: 9,
      departAt,
      modes,
      corridor: null,
    },
    { node: NODE_INDEX.start, lat: 12.97, lon: 77.59, label: 'Start' },
    { node: NODE_INDEX.end, lat: 12.9718, lon: 77.59, label: 'End' },
    { originNodeCar: NODE_INDEX.start, destinationNodeCar: NODE_INDEX.end },
  );
}

describe('three-route planning on a tiny graph', () => {
  it('returns at least one route with the three objectives when possible', () => {
    const result = plan({ bus: false, metro: false, car: true });
    expect(result.routes.length).toBeGreaterThan(0);
    const kinds = new Set(result.routes.flatMap((route) => route.kinds));
    expect(kinds.has('fastest')).toBe(true);
    expect(kinds.has('cleanest')).toBe(true);
  });

  it('cleanest never inhales more than fastest', () => {
    const result = plan({ bus: false, metro: false, car: true });
    const cleanest = result.routes.find((route) => route.kinds.includes('cleanest'))!;
    const fastest = result.routes.find((route) => route.kinds.includes('fastest'))!;
    expect(cleanest.totalDoseUg).toBeLessThanOrEqual(fastest.totalDoseUg + 0.001);
  });

  it('cleanest respects the time guard from config', () => {
    const result = plan({ bus: false, metro: false, car: true });
    const cleanest = result.routes.find((route) => route.kinds.includes('cleanest'))!;
    const fastest = result.routes.find((route) => route.kinds.includes('fastest'))!;
    const allowed = fastest.totalMinutes * 1.3 + 8;
    expect(cleanest.totalMinutes).toBeLessThanOrEqual(allowed + 0.5);
  });

  it('car legs only use car-passable edges', () => {
    const result = plan({ bus: false, metro: false, car: true });
    for (const route of result.routes) {
      for (const leg of route.legs) {
        if (leg.mode !== 'car') continue;
        const edges = (route as unknown as { __edges?: number[] }).__edges;
        void edges;
      }
    }
    // Reconstruct car edges from the graph by matching geometry endpoints.
    const carRoute = result.routes.find((route) => route.family === 'car');
    expect(carRoute).toBeTruthy();
    const coordinates = carRoute!.legs.flatMap((leg) => leg.geometry.coordinates);
    expect(coordinates.length).toBeGreaterThan(1);
    // Every car route vertex must lie on a car-passable edge.
    for (const [lon, lat] of coordinates) {
      const latE6 = Math.round(lat * 1e6);
      const lonE6 = Math.round(lon * 1e6);
      let found = false;
      for (let edge = 0; edge < graph.edgeCount; edge += 1) {
        if (!graph.has(edge, EDGE_FLAG.CAR)) continue;
        const polyline = graph.edgePolyline(edge);
        for (const [edgeLon, edgeLat] of polyline) {
          if (Math.abs(edgeLon * 1e6 - lonE6) < 2 && Math.abs(edgeLat * 1e6 - latE6) < 2) found = true;
        }
      }
      expect(found).toBe(true);
    }
  });

  it('walk-only trips are returned when walking wins', () => {
    const result = plan({ bus: false, metro: false, car: false });
    expect(result.routes.length).toBeGreaterThan(0);
    expect(result.routes[0]!.family).toBe('walk');
  });

  it('every leg carries real geometry with at least two vertices', () => {
    const result = plan({ bus: false, metro: false, car: true });
    for (const route of result.routes) {
      for (const leg of route.legs) {
        expect(leg.geometry.type).toBe('LineString');
        expect(leg.geometry.coordinates.length).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('merges only literally identical paths, never equal scores', () => {
    const result = plan({ bus: false, metro: false, car: false });
    // Identity is the full path, not a score or a leg count: two objectives on the same
    // street at the same speed are still two different routes if their geometry differs.
    const signatures = result.routes.map((route) =>
      route.legs
        .map(
          (leg) =>
            `${leg.mode}:${leg.geometry.coordinates
              .map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)}`)
              .join(';')}`,
        )
        .join('|'),
    );
    expect(new Set(signatures).size).toBe(signatures.length);
    for (const route of result.routes) {
      expect(route.kinds.length).toBeGreaterThanOrEqual(1);
    }
  });
});
