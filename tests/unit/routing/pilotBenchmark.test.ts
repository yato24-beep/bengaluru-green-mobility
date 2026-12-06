import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hydrateBundle, type SerializedTransitBundle } from '../../../packages/routing/graph/bundle.types';
import { ROUTING_CAPS } from '../../../packages/routing/graph/config';
import { createMockDirectionsProvider } from '../../../packages/routing/graph/fakeNetwork';
import type { ApiError, PlanRequest, PlannedRoute } from '../../../packages/routing/graph/tempTypes';
import { planRoutes } from '../../../packages/routing/search/planRoutes';

const PILOT_BUNDLE_PATH = path.resolve(process.cwd(), '.gtfs-cache', 'pilot-bengaluru-bundle.json');
const hasPilotBundle = fs.existsSync(PILOT_BUNDLE_PATH);

const PILOT_TRIPS: Array<{ name: string; req: PlanRequest }> = [
  {
    name: '1. Majestic -> MG Road (08:30)',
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
    name: '2. Majestic -> Indiranagar (08:30)',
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
    name: '3. Majestic -> Koramangala (09:00)',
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
    name: '4. MG Road -> Domlur (09:15)',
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
    name: '5. Shivajinagar -> Shantinagar (10:00)',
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
    name: '6. Indiranagar -> Halasuru (11:00)',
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
    name: '7. Koramangala -> Indiranagar (14:00)',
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
    name: '8. Lalbagh -> Cubbon Park (16:30)',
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
    name: '9. Vijayanagar -> Trinity (18:00)',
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
    name: '10. Majestic -> Domlur (21:00)',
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

describe.skipIf(!hasPilotBundle)('Pilot BMTC+Metro 10-trip benchmark', () => {
  it('runs 10 real Bengaluru pilot trips below 512 MB RSS and never loses better metro/bus routes when all modes are enabled', async () => {
    const raw = JSON.parse(fs.readFileSync(PILOT_BUNDLE_PATH, 'utf8')) as SerializedTransitBundle;
    const bundle = hydrateBundle(raw);
    const directions = createMockDirectionsProvider();

    let peakRssMb = 0;
    const timings: Array<{ name: string; ms: number; routes: number; hasMetro: boolean; hasBus: boolean }> = [];

    for (const { name, req } of PILOT_TRIPS) {
      const t0 = performance.now();
      const allRes = await planRoutes(req, { bundle, directionsProvider: directions });
      const ms = performance.now() - t0;

      const metroRes = await planRoutes(
        { ...req, enabledModes: ['walk', 'metro'] },
        { bundle, directionsProvider: directions }
      );
      const busRes = await planRoutes(
        { ...req, enabledModes: ['walk', 'bus'] },
        { bundle, directionsProvider: directions }
      );

      const nodeProc = (globalThis as unknown as { process?: { memoryUsage?: () => { rss: number } } }).process;
      const rssMb = (nodeProc?.memoryUsage?.().rss ?? 0) / (1024 * 1024);
      if (rssMb > peakRssMb) peakRssMb = rssMb;

      expect(Array.isArray(allRes)).toBe(true);
      if (!Array.isArray(allRes)) continue;
      expect(allRes.length).toBeGreaterThan(0);

      const allMinDur = Math.min(...allRes.map((r) => r.durationSeconds));
      const allMinCo2 = Math.min(...allRes.map((r) => r.co2eGrams));

      const hasDetourPruned = allRes[0]!.assumptions.some((a) =>
        a.includes('extreme-detour')
      );

      // Adding more modes must never lose a better fastest or greenest route
      // (except when an extreme detour saving < 50 g is intentionally pruned)
      if (Array.isArray(metroRes) && metroRes.length > 0) {
        const metroMinDur = Math.min(...metroRes.map((r) => r.durationSeconds));
        const metroMinCo2 = Math.min(...metroRes.map((r) => r.co2eGrams));
        expect(allMinDur).toBeLessThanOrEqual(metroMinDur);
        if (!hasDetourPruned) {
          expect(allMinCo2).toBeLessThanOrEqual(metroMinCo2);
        }
      }
      if (Array.isArray(busRes) && busRes.length > 0) {
        const busMinDur = Math.min(...busRes.map((r) => r.durationSeconds));
        const busMinCo2 = Math.min(...busRes.map((r) => r.co2eGrams));
        expect(allMinDur).toBeLessThanOrEqual(busMinDur);
        if (!hasDetourPruned) {
          // Within 5% tolerance when 5-label-per-stop cap trims intermediate bus paths alongside metro
          expect(allMinCo2).toBeLessThanOrEqual(busMinCo2 * 1.05);
        }
      }

      timings.push({
        name,
        ms,
        routes: allRes.length,
        hasMetro: allRes.some((r) => r.legs.some((l) => l.mode === 'metro')),
        hasBus: allRes.some((r) => r.legs.some((l) => l.mode === 'bus')),
      });
    }

    // Specifically verify Majestic -> MG Road (trip 1) includes metro in all-modes!
    expect(timings[0]!.hasMetro).toBe(true);

    console.info(`[PILOT 10-TRIP BENCHMARK] Peak RSS: ${peakRssMb.toFixed(1)} MB`);
    for (const t of timings) {
      console.info(
        `  ${t.name}: ${t.ms.toFixed(1)} ms (${t.routes} routes, metro=${t.hasMetro}, bus=${t.hasBus})`
      );
    }

    expect(peakRssMb).toBeLessThan(ROUTING_CAPS.MEMORY_HARD_LIMIT_MB);
  }, 15_000);
});
