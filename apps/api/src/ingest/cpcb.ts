import { env, upstreamUrls } from '../config/env.js';
import { model } from '../config/model.js';
import { breakerFor } from '../util/breaker.js';
import { fetchJson } from '../util/http.js';
import type { StationReading } from '../engine/grid.js';

interface DataGovRecord {
  station?: string;
  station_name?: string;
  pollutant_id?: string;
  pollutant_min?: string | number;
  pollutant_max?: string | number;
  pollutant_avg?: string | number;
  avg_value?: string | number;
  latitude?: string | number;
  longitude?: string | number;
  last_update?: string;
  state?: string;
  city?: string;
}

interface DataGovResponse {
  records?: DataGovRecord[];
  count?: number;
  status?: string;
  message?: string;
}

function numberFrom(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '' || /^na$/i.test(trimmed)) return null;
    const parsed = Number(trimmed.replace(/[^0-9.-]/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Parse CPCB's "DD-MM-YYYY HH:MM:SS" (or "DD-MM-YYYY HH:MM") stamp into an
 * ISO timestamp. Returns null when the stamp cannot be parsed, so the caller
 * can drop the record instead of inventing "now".
 */
function parseCpcbTime(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = raw.trim().match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) {
    const fallback = Date.parse(raw.includes('T') ? raw : raw.replace(' ', 'T'));
    return Number.isFinite(fallback) ? new Date(fallback).toISOString() : null;
  }
  const [, dd, mm, yyyy, hh = '0', min = '0', ss = '0'] = match;
  const iso = `${yyyy}-${mm!.padStart(2, '0')}-${dd!.padStart(2, '0')}T${hh.padStart(2, '0')}:${min.padStart(2, '0')}:${ss.padStart(2, '0')}+05:30`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/**
 * CPCB / KSPCB real-time station feed on data.gov.in.
 * Filtered to Bengaluru so the 2000-row cap does not drop our stations.
 */
export async function fetchCpcbStations(): Promise<StationReading[]> {
  if (!env.DATAGOVIN_API_KEY) throw new Error('DATAGOVIN_API_KEY is not configured');
  const breaker = breakerFor('cpcb', 3, 180_000);
  return breaker.run(async () => {
    const url = `${upstreamUrls.dataGov}/${env.DATAGOVIN_RESOURCE_ID}?api-key=${encodeURIComponent(
      env.DATAGOVIN_API_KEY!,
    )}&format=json&limit=2000&filters[city]=Bengaluru`;
    const response = await fetchJson<DataGovResponse>(url);
    const records = response.records ?? [];
    const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
    const readings: StationReading[] = [];

    for (const record of records) {
      const pollutant = String(record.pollutant_id ?? '').toUpperCase().replace(/[^A-Z0-9.]/g, '');
      if (pollutant !== 'PM2.5' && pollutant !== 'PM25') continue;
      const lat = numberFrom(record.latitude);
      const lon = numberFrom(record.longitude);
      if (lat === null || lon === null) continue;
      if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) continue;
      const value = numberFrom(record.pollutant_avg ?? record.avg_value);
      if (value === null) continue;
      const name = record.station ?? record.station_name ?? 'CPCB station';
      const observedAt = parseCpcbTime(record.last_update);
      if (!observedAt) continue;
      readings.push({
        id: `cpcb:${name}:${lat.toFixed(4)},${lon.toFixed(4)}`,
        name,
        source: 'cpcb',
        lat,
        lon,
        pm25: Math.round(value * 10) / 10,
        observedAt,
        fetchedAt: Date.now(),
      });
    }
    return readings;
  });
}
