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
  it('runs 10 real Bengaluru pilot trips below 512 MB RSS', async () => {
    const raw = JSON.parse(fs.readFileSync(PILOT_BUNDLE_PATH, 'utf8')) as SerializedTransitBundle;
    const bundle = hydrateBundle(raw);
    const directions = createMockDirectionsProvider();

    let peakRssMb = 0;
    const timings: Array<{ name: string; ms: number; routes: number }> = [];

    for (const { name, req } of PILOT_TRIPS) {
      const t0 = performance.now();
      const res: PlannedRoute[] | ApiError = await planRoutes(req, {
        bundle,
        directionsProvider: directions,
      });
      const ms = performance.now() - t0;
      const nodeProc = (globalThis as unknown as { process?: { memoryUsage?: () => { rss: number } } }).process;
      const rssMb = (nodeProc?.memoryUsage?.().rss ?? 0) / (1024 * 1024);
      if (rssMb > peakRssMb) peakRssMb = rssMb;

      expect(Array.isArray(res)).toBe(true);
      if (Array.isArray(res)) {
        expect(res.length).toBeGreaterThan(0);
        timings.push({ name, ms, routes: res.length });
      }
    }

    console.info(`[PILOT 10-TRIP BENCHMARK] Peak RSS: ${peakRssMb.toFixed(1)} MB`);
    for (const t of timings) {
      console.info(`  ${t.name}: ${t.ms.toFixed(1)} ms (${t.routes} Pareto routes)`);
    }

    expect(peakRssMb).toBeLessThan(ROUTING_CAPS.MEMORY_HARD_LIMIT_MB);
  });
});
