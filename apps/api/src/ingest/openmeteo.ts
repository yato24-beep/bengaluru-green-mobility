import { upstreamUrls } from '../config/env.js';
import { model } from '../config/model.js';
import { breakerFor } from '../util/breaker.js';
import { fetchJson } from '../util/http.js';
import type { CamsSample } from '../engine/grid.js';
import type { MetContext } from '../engine/exposure.js';

interface CurrentWeather {
  current?: {
    time?: string;
    temperature_2m?: number;
    relative_humidity_2m?: number;
    precipitation?: number;
    wind_speed_10m?: number;
    weather_code?: number;
    pm2_5?: number;
  };
  hourly?: {
    time?: string[];
    pm2_5?: Array<number | null>;
    precipitation?: Array<number | null>;
    wind_speed_10m?: Array<number | null>;
  };
  current_units?: Record<string, string>;
  hourly_units?: Record<string, string>;
  latitude?: number;
  longitude?: number;
}

export interface WeatherSnapshot {
  met: MetContext;
  observedAt: string;
  hourlyForecast: Array<{ time: string; pm25: number | null }>;
}

/** Open-Meteo current weather + hourly forecast (CC BY 4.0, non-commercial). */
export async function fetchWeather(lat: number, lon: number): Promise<WeatherSnapshot> {
  const breaker = breakerFor('openmeteo', 3, 90_000);
  return breaker.run(async () => {
    const url =
      `${upstreamUrls.openMeteo}/forecast?latitude=${lat}&longitude=${lon}` +
      `&current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m` +
      `&hourly=precipitation,wind_speed_10m&forecast_days=2&timezone=Asia%2FKolkata`;
    const response = await fetchJson<CurrentWeather>(url);
    const current = response.current ?? {};
    const met: MetContext = {
      windMs: typeof current.wind_speed_10m === 'number' ? current.wind_speed_10m / 3.6 : 0,
      rainMm: typeof current.precipitation === 'number' ? current.precipitation : 0,
      humidityPct: typeof current.relative_humidity_2m === 'number' ? current.relative_humidity_2m : 50,
    };
    const hourlyForecast = (response.hourly?.time ?? []).map((time, index) => ({
      time,
      pm25: response.hourly?.pm2_5?.[index] ?? null,
    }));
    return {
      met,
      observedAt: current.time ? new Date(current.time).toISOString() : new Date().toISOString(),
      hourlyForecast,
    };
  });
}

/**
 * CAMS PM2.5 on a coarse lattice over the service bbox in ONE multi-coordinate
 * request (Open-Meteo returns an array when latitude/longitude are comma lists).
 * This is the regional background the station interpolation blends towards.
 */
export async function fetchCamsLattice(): Promise<CamsSample[]> {
  const breaker = breakerFor('cams', 3, 180_000);
  return breaker.run(async () => {
    const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
    const steps = 4;
    const lats: string[] = [];
    const lons: string[] = [];
    for (let i = 0; i < steps; i += 1) {
      for (let j = 0; j < steps; j += 1) {
        lats.push((minLat + ((maxLat - minLat) * i) / (steps - 1)).toFixed(4));
        lons.push((minLon + ((maxLon - minLon) * j) / (steps - 1)).toFixed(4));
      }
    }
    const url =
      `${upstreamUrls.openMeteoAq}/air-quality?latitude=${lats.join(',')}` +
      `&longitude=${lons.join(',')}&current=pm2_5&timezone=Asia%2FKolkata`;
    // One request, many coordinates: Open-Meteo answers with an array in that case.
    const response = await fetchJson<CurrentWeather | CurrentWeather[]>(url);
    const list = Array.isArray(response) ? response : [response];
    const samples: CamsSample[] = [];
    for (const entry of list) {
      const value = entry.current?.pm2_5;
      const lat = entry.latitude;
      const lon = entry.longitude;
      if (typeof value !== 'number' || typeof lat !== 'number' || typeof lon !== 'number') continue;
      samples.push({ lat, lon, pm25: value });
    }
    if (samples.length === 0) throw new Error('CAMS returned no usable samples');
    return samples;
  });
}
