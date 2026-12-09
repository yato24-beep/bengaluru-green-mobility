import { env, upstreamUrls } from '../config/env.js';
import { model } from '../config/model.js';
import { TtlCache } from '../util/cache.js';
import { breakerFor } from '../util/breaker.js';
import { fetchJson } from '../util/http.js';
import type { GeocodeResult } from '@zephyr/shared';
import { logger } from '../util/logger.js';

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    name?: string;
    street?: string;
    housenumber?: string;
    district?: string;
    city?: string;
    locality?: string;
    state?: string;
    osm_key?: string;
    osm_value?: string;
  };
}

interface PhotonResponse {
  features?: PhotonFeature[];
}

const cache = new TtlCache<GeocodeResult[]>(5 * 60_000, 400);

function labelOf(feature: PhotonFeature): { label: string; secondary?: string } {
  const p = feature.properties ?? {};
  const street = p.street?.trim();
  const name = p.name?.trim();
  const area = p.district?.trim() || p.locality?.trim() || p.city?.trim();
  // The short, readable name for the place itself; the area is context, not the label.
  const label = name || street || area || p.city?.trim() || 'Unnamed place';
  const context = [street && street !== label ? street : null, area, p.city]
    .filter((part): part is string => Boolean(part))
    .filter((part, index, list) => list.indexOf(part) === index)
    .join(', ');
  return { label, secondary: context && context !== label ? context : undefined };
}

/**
 * Photon (Komoot) geocoding, biased to the Bengaluru bbox. Debounced in the UI,
 * cached here, and used at most once per keystroke burst.
 */
export async function geocode(query: string, limit = 6): Promise<GeocodeResult[]> {
  const normalized = query.trim().toLowerCase();
  if (normalized.length < 2) return [];
  const key = `${normalized}:${limit}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const breaker = breakerFor('photon', 3, 60_000);
  const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
  try {
    const results = await breaker.run(async () => {
      const url =
        `${upstreamUrls.photon}/api?q=${encodeURIComponent(query)}&limit=${Math.min(10, Math.max(1, limit))}` +
        `&bbox=${minLon},${minLat},${maxLon},${maxLat}&lang=en`;
      const response = await fetchJson<PhotonResponse>(url);
      const out: GeocodeResult[] = [];
      for (const feature of response.features ?? []) {
        const coords = feature.geometry?.coordinates;
        if (!coords) continue;
        const [lon, lat] = coords;
        if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) continue;
        const { label, secondary } = labelOf(feature);
        out.push({
          label,
          secondary,
          lat,
          lon,
          kind: feature.properties?.osm_value,
        });
      }
      return out;
    });
    cache.set(key, results);
    return results;
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : error }, 'photon geocode failed');
    return [];
  }
}

/** Reverse geocode with the same bbox bias; returns a coarse label or empty. */
export async function reverseGeocode(lat: number, lon: number): Promise<GeocodeResult | null> {
  const key = `rev:${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = cache.get(key);
  if (cached && cached[0]) return cached[0];
  const breaker = breakerFor('photon', 3, 60_000);
  try {
    const result = await breaker.run(async () => {
      const url = `${upstreamUrls.photon}/reverse?lat=${lat}&lon=${lon}&lang=en`;
      // Naming a location must never hold up a search: one quick attempt, and the
      // offline gazetteer covers the rest.
      const response = await fetchJson<PhotonResponse>(url, { timeoutMs: 2500, retries: 0 });
      const feature = response.features?.[0];
      if (!feature) return null;
      return { label: labelOf(feature).label, lat, lon } satisfies GeocodeResult;
    });
    if (result) cache.set(key, [result]);
    return result;
  } catch {
    return null;
  }
}

export const photonConfigured = Boolean(env.PHOTON_URL);
