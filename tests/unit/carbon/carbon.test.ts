import { describe, expect, it } from 'vitest';
import { calculateLegEmissions } from '../../../packages/carbon/calculate';
import {
  calculateTripCarbonBreakdown,
  compareRouteAgainstGreenest,
} from '../../../packages/carbon/breakdown';
import {
  DEFAULT_FACTOR_REGISTRY,
  type FactorRegistry,
} from '../../../packages/carbon/factors/factorRegistry';

describe('Phase 2: Carbon registry and emissions calculator', () => {
  it('calculates passenger-km modes without dividing by occupancy', () => {
    const bus = calculateLegEmissions('bus', 10_000); // 10 km * 20 g/pax-km = 200 g
    const cab = calculateLegEmissions('cab', 10_000); // 10 km * 93 g/pax-km = 930 g
    const auto = calculateLegEmissions('auto', 5_000); // 5 km * 77 g/pax-km = 385 g
    const moto = calculateLegEmissions('two_wheeler', 10_000); // 10 km * 35 = 350 g

    expect(bus.co2eGrams).toBe(200);
    expect(bus.confidence).toBe('provisional');
    expect(bus.trace.length).toBeGreaterThanOrEqual(3);

    expect(cab.co2eGrams).toBe(930);
    expect(auto.co2eGrams).toBe(385);
    expect(moto.co2eGrams).toBe(350);
  });

  it('calculates metro using kWh/pax-km * CEA grid kg/kWh * 1000', () => {
    // 10 km * 0.042 * 0.675 * 1000 = 283.5 g
    const metro = calculateLegEmissions('metro', 10_000);
    expect(metro.co2eGrams).toBe(283.5);
    expect(metro.confidence).toBe('provisional');
    expect(metro.trace.join(' ')).toContain('0.042');
    expect(metro.trace.join(' ')).toContain('0.675');
  });

  it('returns 0 operational emissions for walk and cycle', () => {
    const walk = calculateLegEmissions('walk', 1200);
    const cycle = calculateLegEmissions('cycle', 3500);
    expect(walk.co2eGrams).toBe(0);
    expect(walk.confidence).toBe('verified');
    expect(cycle.co2eGrams).toBe(0);
  });

  it('divides vehicle-km factors by explicit occupancy (TEST ONLY fixture)', () => {
    const testRegistry: FactorRegistry = {
      ...DEFAULT_FACTOR_REGISTRY,
      factors: {
        ...DEFAULT_FACTOR_REGISTRY.factors,
        test_cab_veh: {
          factorId: 'test_cab_veh',
          mode: 'cab',
          value: 180,
          unit: 'gCO2e_per_vehicle_km',
          occupancyDefault: 1.5,
          boundary: 'operational',
          sourceName: 'TEST ONLY - DO NOT SHIP',
          sourceUrl: 'https://example.invalid',
          validFrom: '2026-12-05',
          version: 'test-only',
          confidence: 'provisional',
        },
      },
    };

    const res = calculateLegEmissions('cab', 10_000, 'test_cab_veh', 2, testRegistry);
    // (10 * 180) / 2 = 900 g
    expect(res.co2eGrams).toBe(900);
  });

  it('returns null and missing confidence for unsourced factors (never 0)', () => {
    const res = calculateLegEmissions('auto', 5000, 'ev_auto_unsourced_v1');
    expect(res.co2eGrams).toBeNull();
    expect(res.confidence).toBe('missing');
    expect(res.factorId).toBe('ev_auto_unsourced_v1');
  });

  it('changes result predictably when a factor changes', () => {
    const base = calculateLegEmissions('bus', 10_000);
    const modifiedRegistry: FactorRegistry = {
      ...DEFAULT_FACTOR_REGISTRY,
      factors: {
        ...DEFAULT_FACTOR_REGISTRY.factors,
        bmtc_bus_pax_v1: {
          ...DEFAULT_FACTOR_REGISTRY.factors.bmtc_bus_pax_v1!,
          value: 40,
        },
      },
    };
    const doubled = calculateLegEmissions('bus', 10_000, undefined, undefined, modifiedRegistry);
    expect(doubled.co2eGrams).toBe(base.co2eGrams! * 2);
  });

  it('computes trip breakdown and greenest-vs-selected comparison', () => {
    const breakdown = calculateTripCarbonBreakdown([
      { mode: 'walk', distanceMeters: 500 },
      { mode: 'metro', distanceMeters: 10_000 },
    ]);
    expect(breakdown.totalCo2eGrams).toBe(283.5);
    expect(breakdown.missingFactorIds).toEqual([]);

    const cmp = compareRouteAgainstGreenest(
      { co2eGrams: 930, durationSeconds: 1800 },
      { co2eGrams: 283.5, durationSeconds: 2700 }
    );
    expect(cmp.extraCo2eGrams).toBe(646.5);
    expect(cmp.minutesSaved).toBe(15);
    expect(cmp.summaryText).toBe('+647 g CO2e for 15 minutes saved');
  });
});
