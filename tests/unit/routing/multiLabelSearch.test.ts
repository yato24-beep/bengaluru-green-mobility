import { describe, expect, it } from 'vitest';
import { DEFAULT_FACTOR_REGISTRY, type FactorRegistry } from '../../../packages/carbon/factors/factorRegistry';
import {
  createFakeTransitBundle,
  createMockDirectionsProvider,
} from '../../../packages/routing/graph/fakeNetwork';
import type { PlanRequest } from '../../../packages/routing/graph/tempTypes';
import { runTransitSearch } from '../../../packages/routing/search/multiLabelSearch';

const MAJESTIC = { lat: 12.9767, lon: 77.5713, label: 'Majestic' };
const INDIRANAGAR = { lat: 12.9784, lon: 77.6387, label: 'Indiranagar' };
const DOMLUR = { lat: 12.961, lon: 77.6387, label: 'Domlur' };

function makeReq(overrides: Partial<PlanRequest> = {}): PlanRequest {
  return {
    origin: MAJESTIC,
    destination: DOMLUR,
    departAt: '2026-12-07T07:50:00+05:30', // Monday
    maxWalkMeters: 1500,
    maxTransfers: 3,
    enabledModes: ['walk', 'bus', 'metro'],
    preference: 0.5,
    ...overrides,
  };
}

describe('Phase 4: Time-dependent multi-label search', () => {
  const bundle = createFakeTransitBundle();
  const directions = createMockDirectionsProvider();

  it('handles same origin and destination with walk-only 0g CO2e', async () => {
    const res = await runTransitSearch(
      makeReq({ destination: MAJESTIC, enabledModes: ['walk'] }),
      bundle,
      directions
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.candidates.length).toBeGreaterThan(0);
    expect(res.candidates[0]!.co2eGrams).toBe(0);
    expect(res.candidates[0]!.steps[0]!.mode).toBe('walk');
  });

  it('finds bus-only route', async () => {
    const res = await runTransitSearch(
      makeReq({ enabledModes: ['walk', 'bus'] }),
      bundle,
      directions
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.candidates.some((c) => c.steps.some((s) => s.mode === 'bus'))).toBe(true);
    expect(res.candidates.every((c) => c.steps.every((s) => s.mode !== 'metro'))).toBe(true);
  });

  it('finds metro-only route and marks frequency_estimate', async () => {
    const res = await runTransitSearch(
      makeReq({ destination: INDIRANAGAR, enabledModes: ['walk', 'metro'] }),
      bundle,
      directions
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const metroRoute = res.candidates.find((c) => c.steps.some((s) => s.mode === 'metro'));
    expect(metroRoute).toBeDefined();
    expect(metroRoute!.hasFrequencyEstimate).toBe(true);
  });

  it('finds multi-modal metro-to-bus transfer and respects transfer buffer (misses 08:22, catches 08:35)', async () => {
    const res = await runTransitSearch(
      makeReq({
        departAt: '2026-12-07T08:01:00+05:30',
        enabledModes: ['walk', 'metro', 'bus'],
      }),
      bundle,
      directions
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const multi = res.candidates.find(
      (c) => c.steps.some((s) => s.mode === 'metro') && c.steps.some((s) => s.mode === 'bus')
    );
    expect(multi).toBeDefined();
    // Must NOT board trip T2 (08:22) because 08:19 + walk 128s + buffer 180s = 08:24:08 > 08:22
    expect(multi!.steps.some((s) => s.tripId === 'T2')).toBe(false);
    expect(multi!.steps.some((s) => s.tripId === 'T0' || s.tripId === 'T3')).toBe(true);
  });

  it('handles calendar exception (2026-12-25 removes weekday bus, adds holiday bus)', async () => {
    // 2026-12-25 is a Friday, but removedDates disables svc_weekday and addedDates enables svc_holiday (10:00 -> 10:25)
    const res = await runTransitSearch(
      makeReq({
        destination: INDIRANAGAR,
        departAt: '2026-12-25T09:50:00+05:30',
        enabledModes: ['walk', 'bus'],
      }),
      bundle,
      directions
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.candidates.some((c) => c.steps.some((s) => s.tripId === 'T7'))).toBe(true);
  });

  it('handles after-midnight (>24:00) trip from previous-day service', async () => {
    const res = await runTransitSearch(
      makeReq({
        destination: INDIRANAGAR,
        departAt: '2026-12-08T00:05:00+05:30', // 00:05 IST -> matches 24:10 yesterday!
        enabledModes: ['walk', 'metro'],
      }),
      bundle,
      directions
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.candidates.some((c) => c.steps.some((s) => s.tripId === 'T6'))).toBe(true);
  });

  it('returns empty candidates when origin is far from any stop', async () => {
    const res = await runTransitSearch(
      makeReq({
        origin: { lat: 13.15, lon: 77.75, label: 'Far North' },
        enabledModes: ['walk', 'bus', 'metro'],
      }),
      bundle,
      directions
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.candidates).toHaveLength(0);
  });

  it('excludes transit mode when its carbon factor is missing (never uses 0)', async () => {
    const missingBusRegistry: FactorRegistry = {
      ...DEFAULT_FACTOR_REGISTRY,
      factors: {
        ...DEFAULT_FACTOR_REGISTRY.factors,
        bmtc_bus_pax_v1: {
          ...DEFAULT_FACTOR_REGISTRY.factors.bmtc_bus_pax_v1!,
          value: null,
          confidence: 'missing',
        },
      },
    };
    const res = await runTransitSearch(
      makeReq({ enabledModes: ['walk', 'bus'] }),
      bundle,
      directions,
      missingBusRegistry
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.excludedMissingFactors).toContain('bmtc_bus_pax_v1');
    expect(res.candidates).toHaveLength(0);
  });
});
