/**
 * Route geometry checks from the build guide (11.4), run against the live API and
 * real data:
 *   - no leg has a 300 m straight gap between consecutive vertices
 *   - consecutive legs meet within 15 m
 *   - bus-only trips are walk + bus + walk (or a clear no-route)
 *
 * Usage: start the API, then `npm run check:routes`
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.API_BASE_URL ?? 'http://127.0.0.1:8080';

interface LatLon {
  lat: number;
  lon: number;
}

interface Leg {
  mode: string;
  geometry: { coordinates: Array<[number, number]> };
}

interface Route {
  id: string;
  family: string;
  legs: Leg[];
}

function metres(a: [number, number], b: [number, number]): number {
  const mid = ((a[1] + b[1]) / 2) * (Math.PI / 180);
  return Math.hypot((b[0] - a[0]) * 111_320 * Math.cos(mid), (b[1] - a[1]) * 110_574);
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function plan(origin: LatLon, destination: LatLon, modes: string[]): Promise<Route[]> {
  const response = await fetch(`${BASE}/api/route`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ origin, destination, modes }),
  });
  if (!response.ok) return [];
  const body = (await response.json()) as { routes?: Route[] };
  return body.routes ?? [];
}

async function main(): Promise<void> {
  const model = JSON.parse(
    readFileSync(resolve('apps/api/src/config/model.config.json'), 'utf8'),
  ) as { service?: { bbox?: [number, number, number, number] } };
  const bbox = model.service?.bbox ?? [77.4, 12.78, 77.78, 13.16];
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const random = mulberry32(7);

  let routesChecked = 0;
  let gapFailures = 0;
  let joinFailures = 0;
  let worstGap = 0;
  let worstJoin = 0;

  for (let attempt = 0; attempt < 40 && routesChecked < 20; attempt += 1) {
    const origin = {
      lat: minLat + random() * (maxLat - minLat),
      lon: minLon + random() * (maxLon - minLon),
    };
    const destination = {
      lat: minLat + random() * (maxLat - minLat),
      lon: minLon + random() * (maxLon - minLon),
    };
    if (metres([origin.lon, origin.lat], [destination.lon, destination.lat]) < 2500) continue;
    const routes = await plan(origin, destination, ['bus', 'metro', 'car']);
    if (routes.length === 0) continue;
    routesChecked += 1;

    for (const route of routes) {
      for (const leg of route.legs) {
        const coords = leg.geometry.coordinates;
        for (let i = 1; i < coords.length; i += 1) {
          const gap = metres(coords[i - 1]!, coords[i]!);
          worstGap = Math.max(worstGap, gap);
          if (gap > 300) gapFailures += 1;
        }
      }
      for (let i = 1; i < route.legs.length; i += 1) {
        const previous = route.legs[i - 1]!.geometry.coordinates.at(-1)!;
        const next = route.legs[i]!.geometry.coordinates[0]!;
        const join = metres(previous, next);
        worstJoin = Math.max(worstJoin, join);
        if (join > 15) joinFailures += 1;
      }
    }
  }

  console.log(`routes checked: ${routesChecked}`);
  console.log(`worst vertex gap: ${worstGap.toFixed(1)} m (rule: <= 300 m, failures ${gapFailures})`);
  console.log(`worst leg join: ${worstJoin.toFixed(1)} m (rule: <= 15 m, failures ${joinFailures})`);

  // Bus-only: the only legal shapes are walk + bus (+ walk), or no route at all.
  let busTrips = 0;
  let busShapeFailures = 0;
  for (let attempt = 0; attempt < 30 && busTrips < 8; attempt += 1) {
    const origin = {
      lat: minLat + random() * (maxLat - minLat),
      lon: minLon + random() * (maxLon - minLon),
    };
    const destination = {
      lat: minLat + random() * (maxLat - minLat),
      lon: minLon + random() * (maxLon - minLon),
    };
    if (metres([origin.lon, origin.lat], [destination.lon, destination.lat]) < 3000) continue;
    const routes = await plan(origin, destination, ['bus']);
    if (routes.length === 0) continue;
    busTrips += 1;
    for (const route of routes) {
      const modes = route.legs.map((leg) => leg.mode);
      const legal = modes.includes('bus') && modes.every((mode) => mode === 'walk' || mode === 'bus');
      if (!legal) {
        busShapeFailures += 1;
        console.log(`  bus-only route with illegal modes: ${modes.join(' > ')}`);
      }
    }
  }
  console.log(`bus-only trips checked: ${busTrips}, illegal shapes: ${busShapeFailures}`);

  const failed = gapFailures > 0 || joinFailures > 0 || busShapeFailures > 0 || routesChecked === 0;
  console.log(failed ? 'ROUTE GEOMETRY CHECKS FAILED' : 'route geometry checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
