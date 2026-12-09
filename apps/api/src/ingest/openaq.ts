import { env, upstreamUrls } from '../config/env.js';
import { model } from '../config/model.js';
import { fetchJson } from '../util/http.js';
import { breakerFor } from '../util/breaker.js';
import type { StationReading } from '../engine/grid.js';
import { toMicrograms } from './normalize.js';

interface OpenAqSensor {
  id: number;
  parameter?: { name?: string; units?: string };
}

interface OpenAqLocation {
  id: number;
  name: string;
  coordinates?: { latitude: number | null; longitude: number | null } | null;
  sensors?: OpenAqSensor[];
  datetimeLast?: { utc?: string } | null;
}

interface OpenAqLocationsResponse {
  results?: OpenAqLocation[];
}

interface OpenAqSensorMeasurements {
  results?: Array<{
    value: number | null;
    parameter?: { units?: string };
    period?: { datetimeTo?: { utc?: string } | null } | null;
    datetime?: { utc?: string } | null;
    coordinates?: { latitude?: number | null; longitude?: number | null } | null;
  }>;
}

const CONCURRENCY = 4;

/**
 * OpenAQ v3.
 *
 * The locations endpoint gives names, coordinates and sensor ids; each PM2.5
 * sensor then reports its own latest measurement. The `/parameters/{id}/latest`
 * endpoint ignores the coordinate filter and returns rows from anywhere in the
 * world, so it is not used here.
 *
 * Readings are returned as-is. Freshness is decided once, centrally, by
 * qualityControl, so a station that stopped reporting months ago is dropped
 * rather than shown as live.
 */
export async function fetchOpenAqStations(): Promise<StationReading[]> {
  if (!env.OPENAQ_API_KEY) throw new Error('OPENAQ_API_KEY is not configured');
  const breaker = breakerFor('openaq', 3, 120_000);
  return breaker.run(async () => {
    const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
    const centerLat = (minLat + maxLat) / 2;
    const centerLon = (minLon + maxLon) / 2;
    const radius = 25_000;
    const headers = { 'x-api-key': env.OPENAQ_API_KEY! };

    const locations = await fetchJson<OpenAqLocationsResponse>(
      `${upstreamUrls.openAq}/locations?coordinates=${centerLat},${centerLon}&radius=${radius}&limit=200`,
      { headers },
    );

    const candidates: Array<{ location: OpenAqLocation; sensor: OpenAqSensor; lat: number; lon: number }> = [];
    for (const location of locations.results ?? []) {
      const lat = location.coordinates?.latitude;
      const lon = location.coordinates?.longitude;
      if (typeof lat !== 'number' || typeof lon !== 'number') continue;
      if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) continue;
      const sensor = location.sensors?.find((entry) => entry.parameter?.name === 'pm25');
      if (!sensor) continue;
      candidates.push({ location, sensor, lat, lon });
    }
    if (candidates.length === 0) return [];

    const readings: StationReading[] = [];
    for (let start = 0; start < candidates.length; start += CONCURRENCY) {
      const batch = candidates.slice(start, start + CONCURRENCY);
      const settled = await Promise.allSettled(
        batch.map(async ({ location, sensor, lat, lon }) => {
          const latest = await fetchJson<OpenAqSensorMeasurements>(
            `${upstreamUrls.openAq}/sensors/${sensor.id}/measurements?limit=1&sort_order=desc`,
            { headers },
          );
          const row = latest.results?.[0];
          const value = row?.value;
          if (value === null || value === undefined) return null;
          const ug = toMicrograms(value, row?.parameter?.units ?? sensor.parameter?.units);
          if (ug === null) return null;
          const observedAt =
            row?.period?.datetimeTo?.utc ??
            row?.datetime?.utc ??
            location.datetimeLast?.utc ??
            new Date().toISOString();
          return {
            id: `openaq:${location.id}:${sensor.id}`,
            name: location.name || `OpenAQ ${location.id}`,
            source: 'openaq' as const,
            lat,
            lon,
            pm25: Math.round(ug * 10) / 10,
            observedAt,
            fetchedAt: Date.now(),
          } satisfies StationReading;
        }),
      );
      for (const result of settled) {
        if (result.status === 'fulfilled' && result.value) readings.push(result.value);
      }
    }
    return readings;
  });
}
