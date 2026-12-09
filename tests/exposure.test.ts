import { describe, expect, it } from 'vitest';
import { AirGrid } from '../apps/api/dist/engine/grid.js';
import { doseFor, segmentConcentration } from '../apps/api/dist/engine/exposure.js';
import { makeStations } from './fixtures/tiny-graph.js';

const grid = AirGrid.build(makeStations(), null);
const baseMet = { windMs: 1, rainMm: 0, humidityPct: 50 };

describe('segment concentration model', () => {
  it('increases with road class at the same location', () => {
    const primary = segmentConcentration(
      { className: 'primary', dMajorM: 10, greenPct: 0 },
      'walk',
      grid,
      baseMet,
      12.9718,
      77.59,
      9,
    );
    const residential = segmentConcentration(
      { className: 'residential', dMajorM: 10, greenPct: 0 },
      'walk',
      grid,
      baseMet,
      12.9718,
      77.59,
      9,
    );
    expect(primary).toBeGreaterThan(residential);
  });

  it('decreases with distance from a major road while walking', () => {
    const near = segmentConcentration(
      { className: 'residential', dMajorM: 2, greenPct: 0 },
      'walk',
      grid,
      baseMet,
      12.9718,
      77.59,
      9,
    );
    const far = segmentConcentration(
      { className: 'residential', dMajorM: 240, greenPct: 0 },
      'walk',
      grid,
      baseMet,
      12.9718,
      77.59,
      9,
    );
    expect(near).toBeGreaterThan(far);
  });

  it('is reduced by green cover and by wind', () => {
    const bare = segmentConcentration(
      { className: 'residential', dMajorM: 50, greenPct: 0 },
      'walk',
      grid,
      baseMet,
      12.9718,
      77.59,
      9,
    );
    const green = segmentConcentration(
      { className: 'residential', dMajorM: 50, greenPct: 90 },
      'walk',
      grid,
      baseMet,
      12.9718,
      77.59,
      9,
    );
    expect(green).toBeLessThan(bare);

    const windy = segmentConcentration(
      { className: 'residential', dMajorM: 50, greenPct: 0 },
      'walk',
      grid,
      { ...baseMet, windMs: 8 },
      12.9718,
      77.59,
      9,
    );
    expect(windy).toBeLessThan(bare);
  });

  it('does not apply the near-road term to in-vehicle modes', () => {
    const walk = segmentConcentration(
      { className: 'primary', dMajorM: 2, greenPct: 0 },
      'walk',
      grid,
      baseMet,
      12.9718,
      77.59,
      9,
    );
    const car = segmentConcentration(
      { className: 'primary', dMajorM: 2, greenPct: 0 },
      'car',
      grid,
      baseMet,
      12.9718,
      77.59,
      9,
    );
    expect(walk).toBeGreaterThan(car);
  });

  it('keeps every value inside the configured clamp', () => {
    const value = segmentConcentration(
      { className: 'motorway', dMajorM: 0, greenPct: 0 },
      'walk',
      grid,
      { windMs: 0, rainMm: 0, humidityPct: 90 },
      12.9718,
      77.59,
      18,
    );
    expect(value).toBeGreaterThanOrEqual(2);
    expect(value).toBeLessThanOrEqual(800);
  });
});

describe('dose', () => {
  it('scales linearly with concentration and duration', () => {
    const one = doseFor(50, 600, 'walk', 'open');
    const two = doseFor(100, 600, 'walk', 'open');
    const three = doseFor(50, 1200, 'walk', 'open');
    expect(two).toBeCloseTo(one * 2, 5);
    expect(three).toBeCloseTo(one * 2, 5);
  });

  it('makes enclosed and air-conditioned environments lower', () => {
    expect(doseFor(100, 600, 'metro', 'underground')).toBeLessThan(doseFor(100, 600, 'walk', 'open'));
    expect(doseFor(100, 600, 'car', 'ac')).toBeLessThan(doseFor(100, 600, 'car', 'windowsOpen'));
    expect(doseFor(100, 600, 'waiting', 'enclosed')).toBeLessThan(
      doseFor(100, 600, 'waiting', 'open'),
    );
  });
});
