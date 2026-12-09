import { describe, expect, it } from 'vitest';
import { leaveOneOut } from '../apps/api/dist/engine/validation.js';
import { qualityControl } from '../apps/api/dist/ingest/normalize.js';
import { BAND_HOURS, bandIndexForHour } from '@zephyr/shared';
import { makeStations } from './fixtures/tiny-graph.js';

describe('leave-one-station-out validation', () => {
  it('reports error metrics for a usable network', () => {
    const stations = makeStations();
    const result = leaveOneOut(stations);
    expect(result.nStations).toBe(2);
    // Fewer than three stations cannot be validated, but the shape stays stable.
    expect(result.mae).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(result.rmse)).toBe(true);
  });

  it('computes a real error with three stations', () => {
    const base = makeStations()[0]!;
    const stations = [
      base,
      { ...base, id: 'b', name: 'B', lat: 12.9808, lon: 77.59, pm25: 60 },
      { ...base, id: 'c', name: 'C', lat: 12.9600, lon: 77.59, pm25: 90 },
    ];
    const result = leaveOneOut(stations);
    expect(result.nStations).toBe(3);
    expect(result.mae).toBeGreaterThan(0);
    expect(result.perStation.length).toBeGreaterThan(0);
  });
});

describe('station quality control', () => {
  const now = Date.now();
  const station = {
    id: 'x',
    name: 'X',
    source: 'openaq' as const,
    lat: 12.97,
    lon: 77.59,
    pm25: 40,
    observedAt: new Date(now).toISOString(),
    fetchedAt: now,
  };

  it('drops negative, impossible and stale readings', () => {
    const result = qualityControl(
      [
        station,
        { ...station, id: 'neg', pm25: -4 },
        { ...station, id: 'huge', pm25: 9999 },
        { ...station, id: 'stale', observedAt: new Date(now - 6 * 3600_000).toISOString() },
      ],
      now,
    );
    expect(result.readings).toHaveLength(1);
    expect(result.dropped.invalid + result.dropped.stale).toBe(3);
  });

  it('merges duplicate stations within 150 m and keeps the fresher one', () => {
    const result = qualityControl(
      [
        { ...station, id: 'old', pm25: 30, observedAt: new Date(now - 10 * 60_000).toISOString() },
        { ...station, id: 'new', pm25: 55, observedAt: new Date(now).toISOString(), lat: 12.9701 },
      ],
      now,
    );
    expect(result.readings).toHaveLength(1);
    expect(result.readings[0]!.id).toBe('new');
    expect(result.dropped.duplicate).toBe(1);
  });
});

describe('transit time bands', () => {
  it('covers every hour exactly once', () => {
    for (let hour = 0; hour < 24; hour += 1) {
      const matches = BAND_HOURS.filter(({ start, end }) =>
        start < end ? hour >= start && hour < end : hour >= start || hour < end,
      );
      expect(matches).toHaveLength(1);
      expect(bandIndexForHour(hour)).toBeGreaterThanOrEqual(0);
      expect(bandIndexForHour(hour)).toBeLessThan(6);
    }
  });

  it('maps the morning peak correctly', () => {
    expect(bandIndexForHour(9)).toBe(1);
    expect(bandIndexForHour(18)).toBe(3);
  });
});
