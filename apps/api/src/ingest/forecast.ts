import { env, upstreamUrls } from '../config/env.js';
import { model } from '../config/model.js';
import { breakerFor } from '../util/breaker.js';
import { fetchJson } from '../util/http.js';

interface AqForecastResponse {
  hourly?: { time?: string[]; pm2_5?: Array<number | null> };
}

export interface ForecastPoint {
  time: number;
  pm25: number;
}

/**
 * CAMS hourly PM2.5 forecast for the city centre, used when the user asks for a
 * departure later in the day. Returns [] when the source is unavailable, in which
 * case the current field is used and the response says so.
 */
export async function fetchCamsForecast(): Promise<ForecastPoint[]> {
  const breaker = breakerFor('cams-forecast', 3, 300_000);
  try {
    return await breaker.run(async () => {
      const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
      const lat = (minLat + maxLat) / 2;
      const lon = (minLon + maxLon) / 2;
      const url =
        `${upstreamUrls.openMeteoAq}/air-quality?latitude=${lat}&longitude=${lon}` +
        `&hourly=pm2_5&forecast_days=2&timezone=Asia%2FKolkata`;
      const response = await fetchJson<AqForecastResponse>(url);
      const times = response.hourly?.time ?? [];
      const values = response.hourly?.pm2_5 ?? [];
      const points: ForecastPoint[] = [];
      for (let i = 0; i < times.length; i += 1) {
        const value = values[i];
        const time = Date.parse(`${times[i]}:00+05:30`);
        if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(time)) continue;
        points.push({ time, pm25: value });
      }
      return points;
    });
  } catch {
    return [];
  }
}

export const camsConfigured = Boolean(env.OPEN_METEO_AQ_URL);
