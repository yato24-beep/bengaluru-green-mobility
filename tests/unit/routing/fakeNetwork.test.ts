import { describe, expect, it } from 'vitest';
import { ROUTING_CAPS } from '../../../packages/routing/graph/config';
import {
  createFakeTransitBundle,
  createMockDirectionsProvider,
} from '../../../packages/routing/graph/fakeNetwork';

describe('Phase 1: Fake 6-stop network and bundle hydration', () => {
  it('hydrates 6 stops and sorts connections by departure per stop', () => {
    const bundle = createFakeTransitBundle();
    expect(bundle.stops).toHaveLength(6);
    expect(bundle.connections.length).toBeGreaterThan(0);

    // Verify TypedArray types
    expect(bundle.connections.fromStop).toBeInstanceOf(Int32Array);
    expect(bundle.connections.depSec).toBeInstanceOf(Int32Array);
    expect(bundle.connections.mode).toBeInstanceOf(Uint8Array);

    // Verify departures are sorted ascending within every stop's CSR range
    for (let s = 0; s < bundle.stops.length; s++) {
      const start = bundle.connections.stopConnStart[s]!;
      const end = bundle.connections.stopConnEnd[s]!;
      for (let i = start; i < end - 1; i++) {
        expect(bundle.connections.fromStop[i]).toBe(s);
        expect(bundle.connections.depSec[i]!).toBeLessThanOrEqual(
          bundle.connections.depSec[i + 1]!
        );
      }
    }
  });

  it('includes after-midnight (>24:00) connection and calendar exception', () => {
    const bundle = createFakeTransitBundle();
    let hasAfterMidnight = false;
    for (let i = 0; i < bundle.connections.length; i++) {
      if (bundle.connections.depSec[i]! >= 86400) {
        hasAfterMidnight = true;
      }
    }
    expect(hasAfterMidnight).toBe(true);
    expect(bundle.services[0]?.removedDates).toContain('2026-12-25');
    expect(bundle.services[1]?.addedDates).toContain('2026-12-25');
  });

  it('provides simulated road and walk directions via injected interface', async () => {
    const provider = createMockDirectionsProvider();
    const walkLeg = await provider.getDirections({
      from: { lat: 12.9767, lon: 77.5713 },
      to: { lat: 12.9756, lon: 77.5728 },
      mode: 'walk',
    });
    const cabLeg = await provider.getDirections({
      from: { lat: 12.9767, lon: 77.5713 },
      to: { lat: 12.961, lon: 77.6387 },
      mode: 'cab',
    });

    expect(walkLeg).not.toBeNull();
    expect(walkLeg!.source).toBe('routed_estimate');
    expect(walkLeg!.distanceMeters).toBeLessThan(ROUTING_CAPS.MAX_WALK_LEG_METERS);
    expect(cabLeg!.durationSeconds).toBeGreaterThan(0);
  });
});
