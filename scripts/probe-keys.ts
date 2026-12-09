/**
 * Calls every configured service once and prints OK or the exact error.
 * Run after filling .env: npm run probe:keys
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function loadEnv(): void {
  for (const candidate of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
    if (!existsSync(candidate)) continue;
    // .env wins over a stale exported shell variable, matching the API loader.
    for (const line of readFileSync(candidate, 'utf8').split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (!match) continue;
      const value = match[2]!.trim().replace(/^["']|["']$/g, '');
      if (value === '') continue;
      process.env[match[1]!] = value;
    }
    return;
  }
}

loadEnv();

interface Probe {
  name: string;
  env: string;
  /** Public endpoints that need no key are always probed. */
  optional?: boolean;
  run: () => Promise<string>;
}

const bbox = '77.4,12.78,77.78,13.16';
const center = '12.9716,77.5946';
const timeout = (ms = 12_000) => AbortSignal.timeout(ms);

async function json(url: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(url, { ...init, signal: timeout() });
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text.slice(0, 200);
  }
  return { status: response.status, body };
}

const probes: Probe[] = [
  {
    name: 'OpenAQ v3 (stations)',
    env: 'OPENAQ_API_KEY',
    run: async () => {
      const response = await json(
        `https://api.openaq.org/v3/locations?coordinates=${center}&radius=25000&limit=5`,
        { headers: { 'x-api-key': process.env.OPENAQ_API_KEY! } },
      );
      if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${JSON.stringify(response.body).slice(0, 160)}`);
      return `${response.body?.results?.length ?? 0} locations near Bengaluru`;
    },
  },
  {
    name: 'CPCB via data.gov.in',
    env: 'DATAGOVIN_API_KEY',
    run: async () => {
      const resource = process.env.DATAGOVIN_RESOURCE_ID ?? '3b01bcb8-0b14-4abf-b6f2-c1bfd384ba69';
      const response = await json(
        `https://api.data.gov.in/resource/${resource}?api-key=${encodeURIComponent(process.env.DATAGOVIN_API_KEY!)}&format=json&limit=5`,
      );
      if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${JSON.stringify(response.body).slice(0, 160)}`);
      return `${response.body?.records?.length ?? 0} records (verify the resource id if 0)`;
    },
  },
  {
    name: 'Open-Meteo forecast',
    env: 'OPEN_METEO_URL',
    optional: true,
    run: async () => {
      const base = process.env.OPEN_METEO_URL ?? 'https://api.open-meteo.com/v1/forecast';
      const response = await json(
        `${base}?latitude=12.9716&longitude=77.5946&current=temperature_2m,wind_speed_10m,relative_humidity_2m,precipitation`,
      );
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      return `wind ${response.body?.current?.wind_speed_10m} km/h`;
    },
  },
  {
    name: 'Open-Meteo air quality (CAMS)',
    env: 'OPEN_METEO_AQ_URL',
    optional: true,
    run: async () => {
      const base = process.env.OPEN_METEO_AQ_URL ?? 'https://air-quality-api.open-meteo.com/v1/air-quality';
      const response = await json(`${base}?latitude=12.8,13.0&longitude=77.4,77.6&current=pm2_5`);
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      const list = Array.isArray(response.body) ? response.body : [response.body];
      return `${list.length} lattice points, first pm2_5 ${list[0]?.current?.pm2_5}`;
    },
  },
  {
    name: 'Photon geocoding',
    env: 'PHOTON_URL',
    optional: true,
    run: async () => {
      const base = process.env.PHOTON_URL ?? 'https://photon.komoot.io';
      const response = await json(`${base.replace(/\/$/, '')}/api?q=Indiranagar&bbox=${bbox}&limit=3`);
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      return `${response.body?.features?.length ?? 0} results`;
    },
  },
  {
    name: 'TomTom traffic (optional)',
    env: 'TOMTOM_API_KEY',
    run: async () => {
      const response = await json(
        `https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?key=${encodeURIComponent(process.env.TOMTOM_API_KEY!)}&point=${center}&unit=KMPH`,
      );
      if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${JSON.stringify(response.body).slice(0, 140)}`);
      return `current ${response.body?.flowSegmentData?.currentSpeed} km/h`;
    },
  },
  {
    name: 'Gemini (insights)',
    env: 'GEMINI_API_KEY',
    run: async () => {
      const model = process.env.GEMINI_MODEL ?? 'gemini-2.0-flash';
      const response = await json(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY!)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: 'Reply with JSON {"ok":true}' }] }],
            generationConfig: { temperature: 0, maxOutputTokens: 32, responseMimeType: 'application/json' },
          }),
        },
      );
      if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${JSON.stringify(response.body).slice(0, 160)}`);
      return `model ${model} answered`;
    },
  },
  {
    name: 'Groq (fallback)',
    env: 'GROQ_API_KEY',
    run: async () => {
      const response = await json('https://api.groq.com/openai/v1/models', {
        headers: { authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      });
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      return `${response.body?.data?.length ?? 0} models`;
    },
  },
  {
    name: 'Google Places (search)',
    env: 'GOOGLE_MAPS_API_KEY',
    run: async () => {
      const key = process.env.GOOGLE_MAPS_API_KEY!;
      const response = await json('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': key,
          'x-goog-fieldmask': 'places.displayName,places.formattedAddress,places.location',
        },
        body: JSON.stringify({ textQuery: 'MG Road Bengaluru', maxResultCount: 3, regionCode: 'IN' }),
      });
      if (response.status !== 200) {
        throw new Error(`HTTP ${response.status}: ${String(response.body?.error?.message ?? JSON.stringify(response.body)).slice(0, 400)}`);
      }
      // /api/geocode calls Autocomplete, not Text Search: probe the method the app uses.
      const autocomplete = await json('https://places.googleapis.com/v1/places:autocomplete', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ input: 'Indiranagar', languageCode: 'en', includedRegionCodes: ['in'] }),
      });
      if (autocomplete.status !== 200 || autocomplete.body?.error) {
        throw new Error(
          `autocomplete HTTP ${autocomplete.status}: ${String(autocomplete.body?.error?.message ?? JSON.stringify(autocomplete.body)).slice(0, 400)}`,
        );
      }
      return `${response.body?.places?.length ?? 0} places, ${autocomplete.body?.suggestions?.length ?? 0} suggestions (key ${key.slice(0, 6)}…)`;
    },
  },
  {
    name: 'Neon Postgres',
    env: 'DATABASE_URL',
    run: async () => {
      const { default: pg } = await import('pg');
      const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
      try {
        const result = await pool.query('select version() as version');
        return String(result.rows[0]?.version ?? '').split(',')[0]!;
      } finally {
        await pool.end();
      }
    },
  },
  {
    name: 'BMTC live ETA (optional)',
    env: 'BMTC_LIVE_BASE',
    run: async () => {
      const response = await fetch(process.env.BMTC_LIVE_BASE!.replace(/\/$/, '') + '/', {
        signal: timeout(5000),
      });
      return `HTTP ${response.status} (unofficial feed; failures are ignored at runtime)`;
    },
  },
];

async function main(): Promise<void> {
  let failures = 0;
  let skipped = 0;
  for (const probe of probes) {
    const configured = probe.optional === true || Boolean(process.env[probe.env]);
    if (!configured) {
      skipped += 1;
      console.log(`SKIP  ${probe.name} (${probe.env} not set)`);
      continue;
    }
    try {
      const detail = await probe.run();
      console.log(`OK    ${probe.name}: ${detail}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL  ${probe.name}: ${error instanceof Error ? error.message : error}`);
    }
  }
  console.log(`\n${probes.length - skipped - failures} ok, ${failures} failed, ${skipped} not configured.`);
  console.log('Fix: put the failing key in .env (or the Render environment) and re-run npm run probe:keys.');
  process.exit(failures > 0 ? 1 : 0);
}

main();
