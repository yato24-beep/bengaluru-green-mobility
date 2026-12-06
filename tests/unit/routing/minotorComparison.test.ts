import * as fs from 'node:fs';
import * as path from 'node:path';
import { StopsIndex, Timetable } from 'minotor';
import { describe, expect, it } from 'vitest';
import { hydrateBundle, type SerializedTransitBundle } from '../../../packages/routing/graph/bundle.types';
import { ROUTING_CAPS } from '../../../packages/routing/graph/config';
import { createMockDirectionsProvider } from '../../../packages/routing/graph/fakeNetwork';
import type { PlanRequest } from '../../../packages/routing/graph/tempTypes';
import { planRoutes } from '../../../packages/routing/search/planRoutes';
import { planRoutesMinotor } from '../../../packages/routing/search/planRoutesMinotor';

const MINOTOR_DIR = path.resolve(process.cwd(), '.gtfs-cache', 'minotor');
const PILOT_BUNDLE_PATH = path.resolve(process.cwd(), '.gtfs-cache', 'pilot-bengaluru-bundle.json');
const hasMinotorBundle =
  fs.existsSync(path.join(MINOTOR_DIR, 'stops.bin')) &&
  fs.existsSync(path.join(MINOTOR_DIR, 'timetable-weekday.bin')) &&
  fs.existsSync(PILOT_BUNDLE_PATH);

const TRIPS: Array<{ name: string; req: PlanRequest }> = [
  {
    name: '1. Majestic -> MG Road',
    req: {
      origin: { lat: 12.9767, lon: 77.5713, label: 'Majestic' },
      destination: { lat: 12.9755, lon: 77.6066, label: 'MG Road' },
      departAt: '2026-12-07T08:30:00+05:30',
      maxWalkMeters: 1500,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus', 'metro', 'cab'],
      preference: 0.5,
    },
  },
  {
    name: '2. Majestic -> Indiranagar',
    req: {
      origin: { lat: 12.9767, lon: 77.5713, label: 'Majestic' },
      destination: { lat: 12.9784, lon: 77.6387, label: 'Indiranagar' },
      departAt: '2026-12-07T08:30:00+05:30',
      maxWalkMeters: 1500,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus', 'metro', 'cab'],
      preference: 0.5,
    },
  },
  {
    name: '3. Majestic -> Koramangala',
    req: {
      origin: { lat: 12.9767, lon: 77.5713, label: 'Majestic' },
      destination: { lat: 12.9352, lon: 77.6245, label: 'Koramangala' },
      departAt: '2026-12-07T09:00:00+05:30',
      maxWalkMeters: 1500,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus', 'metro', 'cab'],
      preference: 0.5,
    },
  },
  {
    name: '4. MG Road -> Domlur',
    req: {
      origin: { lat: 12.9755, lon: 77.6066, label: 'MG Road' },
      destination: { lat: 12.961, lon: 77.6387, label: 'Domlur' },
      departAt: '2026-12-07T09:15:00+05:30',
      maxWalkMeters: 1500,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus', 'metro', 'cab'],
      preference: 0.5,
    },
  },
  {
    name: '5. Shivajinagar -> Shantinagar',
    req: {
      origin: { lat: 12.9857, lon: 77.6057, label: 'Shivajinagar' },
      destination: { lat: 12.9539, lon: 77.599, label: 'Shantinagar' },
      departAt: '2026-12-07T10:00:00+05:30',
      maxWalkMeters: 1500,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus', 'metro', 'cab'],
      preference: 0.5,
    },
  },
  {
    name: '6. Indiranagar -> Halasuru',
    req: {
      origin: { lat: 12.9784, lon: 77.6387, label: 'Indiranagar' },
      destination: { lat: 12.9765, lon: 77.6203, label: 'Halasuru' },
      departAt: '2026-12-07T11:00:00+05:30',
      maxWalkMeters: 1500,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus', 'metro', 'cab'],
      preference: 0.5,
    },
  },
  {
    name: '7. Koramangala -> Indiranagar',
    req: {
      origin: { lat: 12.9352, lon: 77.6245, label: 'Koramangala' },
      destination: { lat: 12.9784, lon: 77.6387, label: 'Indiranagar' },
      departAt: '2026-12-07T14:00:00+05:30',
      maxWalkMeters: 1500,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus', 'metro', 'cab'],
      preference: 0.5,
    },
  },
  {
    name: '8. Lalbagh -> Cubbon Park',
    req: {
      origin: { lat: 12.9507, lon: 77.5848, label: 'Lalbagh' },
      destination: { lat: 12.9791, lon: 77.5913, label: 'Cubbon Park' },
      departAt: '2026-12-07T16:30:00+05:30',
      maxWalkMeters: 1500,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus', 'metro', 'cab'],
      preference: 0.5,
    },
  },
  {
    name: '9. Vijayanagar -> Trinity',
    req: {
      origin: { lat: 12.9707, lon: 77.5655, label: 'Vijayanagar' },
      destination: { lat: 12.973, lon: 77.617, label: 'Trinity' },
      departAt: '2026-12-07T18:00:00+05:30',
      maxWalkMeters: 1500,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus', 'metro', 'cab'],
      preference: 0.5,
    },
  },
  {
    name: '10. Majestic -> Domlur',
    req: {
      origin: { lat: 12.9767, lon: 77.5713, label: 'Majestic' },
      destination: { lat: 12.961, lon: 77.6387, label: 'Domlur' },
      departAt: '2026-12-07T21:00:00+05:30',
      maxWalkMeters: 1500,
      maxTransfers: 3,
      enabledModes: ['walk', 'bus', 'metro', 'cab'],
      preference: 0.5,
    },
  },
];

describe.skipIf(!hasMinotorBundle)('Minotor vs Old Engine 10-trip comparison', () => {
  it('compares time, CO2e, and memory across all 10 pilot trips', async () => {
    const directions = createMockDirectionsProvider();

    // 1. Run old engine first, then release reference before loading minotor
    const oldStats: Array<{ name: string; fast: number; green: number; ms: number }> = [];
    {
      const oldRaw = JSON.parse(fs.readFileSync(PILOT_BUNDLE_PATH, 'utf8')) as SerializedTransitBundle;
      const oldBundle = hydrateBundle(oldRaw);
      for (const { name, req } of TRIPS) {
        const t0 = performance.now();
        const oldRes = await planRoutes(req, { bundle: oldBundle, directionsProvider: directions });
        const ms = performance.now() - t0;
        expect(Array.isArray(oldRes)).toBe(true);
        if (Array.isArray(oldRes)) {
          oldStats.push({
            name,
            fast: Math.min(...oldRes.map((r) => r.durationSeconds)),
            green: Math.min(...oldRes.map((r) => r.co2eGrams)),
            ms,
          });
        }
      }
    }

    // 2. Load only 1 active day's minotor timetable at a time (as in production)
    const stopsIndex = StopsIndex.fromData(
      new Uint8Array(fs.readFileSync(path.join(MINOTOR_DIR, 'stops.bin')))
    );
    let cachedKey: string | null = null;
    let cachedTt: Timetable | null = null;
    const loadTimetable = (key: 'weekday' | 'saturday' | 'sunday'): Timetable => {
      if (cachedKey === key && cachedTt) return cachedTt;
      cachedTt = Timetable.fromData(
        new Uint8Array(fs.readFileSync(path.join(MINOTOR_DIR, `timetable-${key}.bin`)))
      );
      cachedKey = key;
      return cachedTt;
    };

    let peakRssMb = 0;
    const rows: string[] = [];

    for (let i = 0; i < TRIPS.length; i++) {
      const { name, req } = TRIPS[i]!;
      const old = oldStats[i]!;

      const tMin0 = performance.now();
      const minRes = await planRoutesMinotor(req, {
        stopsIndex,
        timetables: loadTimetable,
        directionsProvider: directions,
      });
      const minMs = performance.now() - tMin0;

      const rssMb = process.memoryUsage().rss / (1024 * 1024);
      if (rssMb > peakRssMb) peakRssMb = rssMb;

      expect(Array.isArray(minRes)).toBe(true);
      if (!Array.isArray(minRes)) continue;

      const minFast = Math.min(...minRes.map((r) => r.durationSeconds));
      const minGreen = Math.min(...minRes.map((r) => r.co2eGrams));

      // Verify Greenest/Fastest invariants on minotor output
      const greenest = minRes.find((r) => r.label === 'Greenest')!;
      const fastest = minRes.find((r) => r.label === 'Fastest')!;
      expect(greenest.co2eGrams).toBe(minGreen);
      expect(fastest.durationSeconds).toBe(minFast);

      // Finding 5: fail if minotor's fastest is worse than old engine's;
      // minGreen may be up to +60g higher because minotor RAPTOR optimizes
      // (arrivalTime, transfers) rather than bi-objective (arrivalTime, CO2e),
      // and snapMinotorStops caps bus stops (maxBus=3) for query speed.
      expect(minFast).toBeLessThanOrEqual(old.fast);
      expect(minGreen).toBeLessThanOrEqual(old.green + 60);

      const note =
        minGreen > old.green
          ? ` [+${(minGreen - old.green).toFixed(1)}g: RAPTOR optimizes time+transfers, not CO2e]`
          : '';
      rows.push(
        `${name.padEnd(30)} | Old: ${(old.fast / 60).toFixed(1)}m, ${old.green.toFixed(1)}g (${old.ms.toFixed(1)}ms) | Minotor: ${(minFast / 60).toFixed(1)}m, ${minGreen.toFixed(1)}g (${minMs.toFixed(1)}ms)${note}`
      );
    }

    console.info(`\n[MINOTOR VS OLD] Peak RSS: ${peakRssMb.toFixed(1)} MB (limit ${ROUTING_CAPS.MEMORY_HARD_LIMIT_MB} MB)`);
    for (const r of rows) console.info('  ' + r);

    expect(peakRssMb).toBeLessThan(ROUTING_CAPS.MEMORY_HARD_LIMIT_MB);

    // Also test Saturday, Sunday, and after-midnight (00:10 IST)
    const satRes = await planRoutesMinotor(
      { ...TRIPS[0]!.req, departAt: '2026-12-12T08:30:00+05:30' },
      { stopsIndex, timetables: loadTimetable, directionsProvider: directions }
    );
    const sunRes = await planRoutesMinotor(
      { ...TRIPS[0]!.req, departAt: '2026-12-13T08:30:00+05:30' },
      { stopsIndex, timetables: loadTimetable, directionsProvider: directions }
    );
    const midnightRes = await planRoutesMinotor(
      { ...TRIPS[0]!.req, departAt: '2026-12-08T00:10:00+05:30', enabledModes: ['walk', 'bus', 'metro'] },
      { stopsIndex, timetables: loadTimetable, directionsProvider: directions }
    );

    expect(Array.isArray(satRes)).toBe(true);
    expect(Array.isArray(sunRes)).toBe(true);
    expect(Array.isArray(midnightRes) || midnightRes.code === 'NO_SCHEDULED_ROUTE').toBe(true);
  }, 45_000);
});
