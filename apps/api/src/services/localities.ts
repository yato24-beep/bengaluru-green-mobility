import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from '../util/logger.js';
import { planarM } from '../util/geo.js';

/**
 * Human names for H3 cells.
 *
 * Cells are ~0.5 km across and their ids ("8861892ec3fffff") mean nothing to a
 * reader. Reverse-geocoding every cell against a public service does not survive
 * rate limits (Photon blocks bursts, Google Geocoding needs billing), so the build
 * ships an OSM place gazetteer (`data-pipeline/build-localities.ts`) and we pick the
 * nearest named place at runtime: offline, instant and deterministic.
 */

interface Place {
  name: string;
  kind: string;
  lat: number;
  lon: number;
}

export interface Locality {
  name: string;
  kind: string;
  distanceM: number;
}

/** Neighbourhood-level kinds, finest first. */
const NEARBY_KINDS = new Set(['neighbourhood', 'quarter', 'suburb', 'city_district', 'borough', 'locality']);
/** Coarser kinds, used only when nothing neighbourhood-level is close. */
const COARSE_KINDS = new Set(['town', 'village', 'city']);

const NEARBY_MAX_M = 6000;
const COARSE_MAX_M = 12_000;

let places: Place[] | null = null;
let loadFailed = false;

function loadPlaces(): Place[] {
  if (places) return places;
  if (loadFailed) return [];
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../../data/localities.json'),
    resolve(here, '../../../data/localities.json'),
    resolve(process.cwd(), 'apps/api/data/localities.json'),
    resolve(process.cwd(), 'data/localities.json'),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { places?: Place[] };
      places = (parsed.places ?? []).filter(
        (place) => typeof place?.name === 'string' && Number.isFinite(place.lat) && Number.isFinite(place.lon),
      );
      logger.info({ count: places.length }, 'locality gazetteer loaded');
      return places;
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : error },
        'locality gazetteer unreadable',
      );
    }
  }
  loadFailed = true;
  logger.warn('locality gazetteer not found: cells will show their ids only');
  return [];
}

const cache = new Map<string, Locality | null>();

/** Nearest named place to a point, preferring neighbourhood-level names. */
export function localityFor(lat: number, lon: number, cell?: string): Locality | null {
  const key = cell ?? `${lat.toFixed(5)},${lon.toFixed(5)}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  let nearby: { place: Place; distance: number } | null = null;
  let coarse: { place: Place; distance: number } | null = null;
  for (const place of loadPlaces()) {
    // Cheap rejection before the trigonometry.
    if (Math.abs(place.lat - lat) > 0.12 || Math.abs(place.lon - lon) > 0.12) continue;
    const distance = planarM(lat, lon, place.lat, place.lon);
    if (NEARBY_KINDS.has(place.kind)) {
      if (distance <= NEARBY_MAX_M && (!nearby || distance < nearby.distance)) nearby = { place, distance };
    } else if (COARSE_KINDS.has(place.kind)) {
      if (distance <= COARSE_MAX_M && (!coarse || distance < coarse.distance)) coarse = { place, distance };
    }
  }

  const hit = nearby ?? coarse;
  const value: Locality | null = hit
    ? { name: hit.place.name, kind: hit.place.kind, distanceM: Math.round(hit.distance) }
    : null;
  cache.set(key, value);
  return value;
}

/** The on-screen label: the area name, or null when the gazetteer has no match. */
export function areaName(lat: number, lon: number, cell?: string): string | null {
  return localityFor(lat, lon, cell)?.name ?? null;
}

export function gazetteerSize(): number {
  return loadPlaces().length;
}
