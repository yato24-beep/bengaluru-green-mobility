import * as fs from 'node:fs';
import * as path from 'node:path';
import { StopsIndex, Timetable } from 'minotor';
import { describe, expect, it } from 'vitest';
import { createMockDirectionsProvider } from '../../../packages/routing/graph/fakeNetwork';
import type { ApiError, PlannedRoute } from '../../../packages/routing/graph/tempTypes';
import { planRoutesMinotor } from '../../../packages/routing/search/planRoutesMinotor';

const MINOTOR_DIR = path.resolve(process.cwd(), '.gtfs-cache', 'minotor');
const hasMinotor =
  fs.existsSync(path.join(MINOTOR_DIR, 'stops.bin')) &&
  fs.existsSync(path.join(MINOTOR_DIR, 'timetable-weekday.bin'));

function isApiError(res: PlannedRoute[] | ApiError): res is ApiError {
  return !Array.isArray(res);
}

describe.skipIf(!hasMinotor)('Minotor review fixes (TDD failing tests)', () => {
  const stopsIndex = StopsIndex.fromData(
    new Uint8Array(fs.readFileSync(path.join(MINOTOR_DIR, 'stops.bin')))
  );
  const weekdayTt = Timetable.fromData(
    new Uint8Array(fs.readFileSync(path.join(MINOTOR_DIR, 'timetable-weekday.bin')))
  );
  const timetables = { weekday: weekdayTt, saturday: weekdayTt, sunday: weekdayTt };
  const directions = createMockDirectionsProvider();

  it('1 & 4. Vijayanagar -> Trinity rides to Trinity (egress walk < 600m) and includes intermediate stop geometry', async () => {
    const res = await planRoutesMinotor(
      {
        origin: { lat: 12.9707, lon: 77.5655, label: 'Vijayanagar' },
        destination: { lat: 12.973, lon: 77.617, label: 'Trinity' },
        departAt: '2026-12-07T18:00:00+05:30',
        maxWalkMeters: 1500,
        maxTransfers: 3,
        enabledModes: ['walk', 'metro'],
        preference: 0.5,
      },
      { stopsIndex, timetables, directionsProvider: directions }
    );

    expect(isApiError(res)).toBe(false);
    if (isApiError(res)) return;

    const metroRoute = res[0]!;
    const lastWalk = metroRoute.legs[metroRoute.legs.length - 1]!;
    expect(lastWalk.mode).toBe('walk');
    // Must alight near Trinity (< 600m walk), NOT at MG Road (1484m walk)
    expect(lastWalk.distanceMeters).toBeLessThan(600);

    // Vehicle leg must follow intermediate stops along the trip's stop sequence
    const metroLeg = metroRoute.legs.find((l) => l.mode === 'metro')!;
    expect(metroLeg.geometry.length).toBeGreaterThan(2);
  });

  it('3. returns DATE_OUTSIDE_FEED_RANGE when departAt is outside the feed calendar range', async () => {
    const res = await planRoutesMinotor(
      {
        origin: { lat: 12.9767, lon: 77.5713, label: 'Majestic' },
        destination: { lat: 12.9755, lon: 77.6066, label: 'MG Road' },
        departAt: '2025-01-01T08:30:00+05:30',
        maxWalkMeters: 1500,
        maxTransfers: 3,
        enabledModes: ['walk', 'metro'],
        preference: 0.5,
      },
      {
        stopsIndex,
        timetables,
        directionsProvider: directions,
        feedRange: { startDate: '2026-11-09', endDate: '2027-12-04' },
      } as never
    );

    expect(isApiError(res)).toBe(true);
    if (!isApiError(res)) return;
    expect(res.code).toBe('DATE_OUTSIDE_FEED_RANGE');
  });
});
