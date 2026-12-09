import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

/**
 * Adapter tests against recorded payload shapes, plus failure injection:
 * timeout-free 500s, empty bodies and provider errors. No request reaches the
 * network: msw fails the test on any unhandled request.
 */
// The Google Places and TomTom adapters are key-gated: with no key they return [] or
// null before they call the network, and msw never sees a request. CI has no .env, so
// set a dummy key for each. The requests are still intercepted, never sent.
process.env.OPENAQ_API_KEY = 'test-openaq-key';
process.env.GOOGLE_MAPS_API_KEY = 'test-google-key';
process.env.TOMTOM_API_KEY = 'test-tomtom-key';

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.resetModules();
  delete process.env.DATAGOVIN_API_KEY;
});
afterAll(() => server.close());

describe('OpenAQ adapter', () => {
  it('maps a location and its PM2.5 latest reading', async () => {
    server.use(
      http.get('https://api.openaq.org/v3/locations', () =>
        HttpResponse.json({
          results: [
            {
              id: 8118,
              name: 'BTM Layout, Bengaluru',
              coordinates: { latitude: 12.9135, longitude: 77.5951 },
              sensors: [{ id: 1, parameter: { name: 'pm25', units: 'µg/m³' } }],
              datetimeLast: { utc: '2026-12-07T06:00:00Z' },
            },
          ],
        }),
      ),
      http.get('https://api.openaq.org/v3/sensors/:sensorId/measurements', () =>
        HttpResponse.json({
          results: [
            {
              value: 41.6,
              parameter: { units: 'µg/m³' },
              period: { datetimeTo: { utc: '2026-12-07T06:00:00Z' } },
            },
          ],
        }),
      ),
    );

    const { fetchOpenAqStations } = await import('../apps/api/src/ingest/openaq.js');
    const readings = await fetchOpenAqStations();
    expect(readings).toHaveLength(1);
    expect(readings[0]).toMatchObject({
      name: 'BTM Layout, Bengaluru',
      source: 'openaq',
      pm25: 41.6,
      lat: 12.9135,
      lon: 77.5951,
    });
  });

  it('surfaces a 401 as an error instead of inventing readings', async () => {
    server.use(
      http.get('https://api.openaq.org/v3/locations', () =>
        HttpResponse.json({ detail: 'Invalid credentials' }, { status: 401 }),
      ),
    );
    const { fetchOpenAqStations } = await import('../apps/api/src/ingest/openaq.js');
    await expect(fetchOpenAqStations()).rejects.toThrow(/401/);
  });

  it('rejects an empty body', async () => {
    server.use(http.get('https://api.openaq.org/v3/locations', () => new HttpResponse('')));
    const { fetchOpenAqStations } = await import('../apps/api/src/ingest/openaq.js');
    await expect(fetchOpenAqStations()).rejects.toThrow(/Empty response body/);
  });
});

describe('CPCB data.gov.in adapter', () => {
  it('keeps only PM2.5 records inside the service box', async () => {
    process.env.DATAGOVIN_API_KEY = 'test-key';
    server.use(
      http.get('https://api.data.gov.in/resource/:id', () =>
        HttpResponse.json({
          records: [
            {
              station: 'Hebbal, Bengaluru',
              pollutant_id: 'PM2.5',
              pollutant_avg: '38',
              latitude: '13.0292',
              longitude: '77.5859',
              last_update: '2026-12-07 06:00:00',
            },
            {
              station: 'Outside the box',
              pollutant_id: 'PM2.5',
              pollutant_avg: '80',
              latitude: '19.0760',
              longitude: '72.8777',
              last_update: '2026-12-07 06:00:00',
            },
            {
              station: 'Hebbal, Bengaluru',
              pollutant_id: 'NO2',
              pollutant_avg: '91',
              latitude: '13.0292',
              longitude: '77.5859',
              last_update: '2026-12-07 06:00:00',
            },
          ],
        }),
      ),
    );
    const { fetchCpcbStations } = await import('../apps/api/src/ingest/cpcb.js');
    const readings = await fetchCpcbStations();
    expect(readings).toHaveLength(1);
    expect(readings[0]).toMatchObject({ name: 'Hebbal, Bengaluru', pm25: 38, source: 'cpcb' });
  });

  it('returns [] for an empty record set', async () => {
    process.env.DATAGOVIN_API_KEY = 'test-key';
    server.use(http.get('https://api.data.gov.in/resource/:id', () => HttpResponse.json({ records: [] })));
    const { fetchCpcbStations } = await import('../apps/api/src/ingest/cpcb.js');
    await expect(fetchCpcbStations()).resolves.toEqual([]);
  });

});

describe('Google Places adapter', () => {
  it('maps autocomplete suggestions to short labels and drops results outside the box', async () => {
    server.use(
      http.post('https://places.googleapis.com/v1/places:autocomplete', () =>
        HttpResponse.json({
          suggestions: [
            {
              placePrediction: {
                placeId: 'kfc-brigade',
                structuredFormat: {
                  mainText: { text: 'KFC' },
                  secondaryText: { text: 'Brigade Road, Bengaluru' },
                },
                types: ['fast_food_restaurant'],
              },
            },
            {
              placePrediction: {
                placeId: 'mumbai',
                structuredFormat: {
                  mainText: { text: 'Mumbai' },
                  secondaryText: { text: 'Maharashtra' },
                },
                types: ['locality'],
              },
            },
          ],
        }),
      ),
      http.get('https://places.googleapis.com/v1/places/:placeId', ({ params }) => {
        if (params.placeId === 'kfc-brigade') {
          return HttpResponse.json({
            displayName: { text: 'KFC' },
            shortFormattedAddress: 'Brigade Road, Bengaluru',
            location: { latitude: 12.9718, longitude: 77.6075 },
            types: ['fast_food_restaurant'],
          });
        }
        return HttpResponse.json({
          displayName: { text: 'Mumbai' },
          shortFormattedAddress: 'Maharashtra',
          location: { latitude: 19.076, longitude: 72.8777 },
        });
      }),
    );
    const { googlePlacesSearch } = await import('../apps/api/src/ingest/google.js');
    const hits = await googlePlacesSearch('KFC', 5);
    expect(hits).toHaveLength(1);
    // The label is the establishment name, never the full formatted address.
    expect(hits[0]?.label).toBe('KFC');
    expect(hits[0]?.secondary).toBe('Brigade Road, Bengaluru');
    expect(hits[0]?.lat).toBeCloseTo(12.9718);
  });

  it('returns [] on a restricted key so the caller falls back to Photon', async () => {
    server.use(
      http.post('https://places.googleapis.com/v1/places:autocomplete', () =>
        HttpResponse.json(
          { error: { status: 'PERMISSION_DENIED', message: 'API key not authorized' } },
          { status: 403 },
        ),
      ),
    );
    const { googlePlacesSearch } = await import('../apps/api/src/ingest/google.js');
    await expect(googlePlacesSearch('MG Road', 5)).resolves.toEqual([]);
  });
});

describe('TomTom traffic adapter', () => {
  const graph = {
    edgeCount: 4,
    has: () => true,
    classOf: () => 'primary',
    edgeFrom: new Uint32Array([0, 1, 2, 3]),
    edgeTo: new Uint32Array([1, 2, 3, 0]),
    lat: new Int32Array([12_970_000, 12_971_000, 12_972_000, 12_973_000]),
    lon: new Int32Array([77_590_000, 77_591_000, 77_592_000, 77_593_000]),
  };

  it('turns flow samples into a congestion factor', async () => {
    server.use(
      http.get('https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json', () =>
        HttpResponse.json({
          flowSegmentData: { currentSpeed: 18, freeFlowSpeed: 36, confidence: 0.9, roadClosure: false },
        }),
      ),
    );
    const { fetchCongestion } = await import('../apps/api/src/ingest/traffic.js');
    const result = await fetchCongestion(graph as never);
    expect(result).not.toBeNull();
    // 36 km/h free flow at 18 km/h actual halves the speed, clamped at 0.7.
    expect(result?.primary).toBeGreaterThanOrEqual(0.7);
    expect(result?.primary).toBeLessThan(1);
  });

  it('falls back to the time-of-day profile when the service errors', async () => {
    server.use(
      http.get(
        'https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json',
        () => HttpResponse.json({ error: 'boom' }, { status: 500 }),
      ),
    );
    const { fetchCongestion } = await import('../apps/api/src/ingest/traffic.js');
    await expect(fetchCongestion(graph as never)).resolves.toBeNull();
  });

  it('returns null without a graph, without calling the network', async () => {
    const { fetchCongestion } = await import('../apps/api/src/ingest/traffic.js');
    await expect(fetchCongestion(null)).resolves.toBeNull();
  });
});
