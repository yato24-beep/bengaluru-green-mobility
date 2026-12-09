import { env, upstreamUrls } from '../config/env.js';
import { model } from '../config/model.js';
import { breakerFor } from '../util/breaker.js';
import { fetchJson } from '../util/http.js';
import type { StationReading } from '../engine/grid.js';

/**
 * CPCB / KSPCB station readings mirrored by the XKDR Forum air quality API.
 *
 * OpenAQ rejects keys that are not registered for the current v3 account and
 * data.gov.in rate-limits its shared demo key, so this mirror keeps the map
 * honest with the same official stations. It is a fallback, never a substitute:
 * the upstream name in /api/meta says exactly where the numbers came from.
 */

interface XkdrStation {
  station_id: string;
  station_name: string;
  latitude: number | string;
  longitude: number | string;
  source: string;
}

interface XkdrStationsResponse {
  data?: XkdrStation[];
}

interface XkdrMeasurement {
  station_id: string;
  parameter_name: string;
  period_start: string;
  mean: number | string;
}

interface XkdrMeasurementsResponse {
  data?: XkdrMeasurement[];
}

function isoIst(naive: string): number {
  // CPCB rows are naive timestamps in IST (UTC+05:30), stamped at the hour.
  const parsed = Date.parse(`${naive}+05:30`);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function dateInIst(daysAgo: number): string {
  const millis = Date.now() + 5.5 * 3600_000 - daysAgo * 86_400_000;
  return new Date(millis).toISOString().slice(0, 10);
}

export async function fetchXkdrStations(): Promise<StationReading[]> {
  if (!env.XKDR_API_KEY) throw new Error('XKDR_API_KEY is not configured');
  const breaker = breakerFor('xkdr', 3, 180_000);
  return breaker.run(async () => {
    const headers = { Authorization: `Bearer ${env.XKDR_API_KEY}` };
    const [stationsResponse, measurementsResponse] = await Promise.all([
      fetchJson<XkdrStationsResponse>(`${upstreamUrls.xkdr}/v1/stations?city=Bengaluru`, { headers }),
      fetchJson<XkdrMeasurementsResponse>(
        // Raw rows: the aggregated endpoint returns 500 for date-bounded queries.
        `${upstreamUrls.xkdr}/v1/measurements?city=Bengaluru&parameter=PM2.5&format=json&limit=5000&start=${dateInIst(
          3,
        )}&end=${dateInIst(0)}`,
        { headers },
      ),
    ]);

    const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
    const latest = new Map<string, { value: number; at: number }>();
    for (const row of measurementsResponse.data ?? []) {
      if (row.parameter_name !== 'PM2.5') continue;
      const value = Number(row.mean);
      const at = isoIst(row.period_start);
      if (!Number.isFinite(value) || value < 0 || !Number.isFinite(at)) continue;
      const current = latest.get(row.station_id);
      if (!current || at > current.at) latest.set(row.station_id, { value, at });
    }

    const readings: StationReading[] = [];
    const seen = new Set<string>();
    for (const station of stationsResponse.data ?? []) {
      const lat = Number(station.latitude);
      const lon = Number(station.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) continue;
      const reading = latest.get(station.station_id);
      if (!reading) continue;
      const name = station.station_name.replace(/\s*-\s*(CPCB|KSPCB)$/i, '').trim();
      const id = `cpcb:${name}:${lat.toFixed(4)},${lon.toFixed(4)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      readings.push({
        id,
        name: name || 'CPCB station',
        source: 'cpcb',
        lat,
        lon,
        pm25: Math.round(reading.value * 10) / 10,
        observedAt: new Date(reading.at).toISOString(),
        fetchedAt: Date.now(),
      });
    }
    return readings;
  });
}
