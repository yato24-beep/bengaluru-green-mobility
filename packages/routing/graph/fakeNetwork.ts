import {
  hydrateBundle,
  type DirectionsLeg,
  type DirectionsMode,
  type DirectionsProvider,
  type SerializedTransitBundle,
  type TransitBundle,
} from './bundle.types';
import type { LatLon } from './tempTypes';

/**
 * SIMULATED 6-stop Bengaluru-inspired network for unit tests and offline dev.
 * Labelled `simulated` in manifest notes; never ship as real schedule data.
 */
export function createFakeSerializedBundle(): SerializedTransitBundle {
  const fromStop: number[] = [];
  const toStop: number[] = [];
  const depSec: number[] = [];
  const arrSec: number[] = [];
  const tripIdx: number[] = [];
  const routeIdx: number[] = [];
  const serviceIdx: number[] = [];
  const mode: Array<0 | 1> = [];
  const distanceMeters: number[] = [];
  const isFrequencyEstimate: number[] = [];

  function addConn(
    fs: number,
    ts: number,
    dep: number,
    arr: number,
    tIdx: number,
    rIdx: number,
    sIdx: number,
    m: 0 | 1,
    dist: number,
    freqEst: 0 | 1 = 0
  ) {
    fromStop.push(fs);
    toStop.push(ts);
    depSec.push(dep);
    arrSec.push(arr);
    tripIdx.push(tIdx);
    routeIdx.push(rIdx);
    serviceIdx.push(sIdx);
    mode.push(m);
    distanceMeters.push(dist);
    isFrequencyEstimate.push(freqEst);
  }

  const h = (hr: number, min: number) => hr * 3600 + min * 60;

  // Trip 0: BMTC-335E (weekday) 08:00 -> 08:25 -> 08:37
  addConn(0, 4, h(8, 0), h(8, 25), 0, 0, 0, 0, 8500, 0);
  addConn(4, 5, h(8, 27), h(8, 37), 0, 0, 0, 0, 2500, 0);

  // Trip 1: BMTC-335E (weekday) 09:00 -> 09:25 -> 09:37
  addConn(0, 4, h(9, 0), h(9, 25), 1, 0, 0, 0, 8500, 0);
  addConn(4, 5, h(9, 27), h(9, 37), 1, 0, 0, 0, 2500, 0);

  // Trip 2: BMTC-201 (daily) 08:22 -> 08:30 (tight/missed from 08:19 metro)
  addConn(4, 5, h(8, 22), h(8, 30), 2, 1, 2, 0, 2500, 0);

  // Trip 3: BMTC-201 (daily) 08:35 -> 08:43 (catchable from 08:19 metro)
  addConn(4, 5, h(8, 35), h(8, 43), 3, 1, 2, 0, 2500, 0);

  // Trip 4: PURPLE Metro (daily, frequency_estimate) 08:05 -> 08:12 -> 08:19
  addConn(1, 2, h(8, 5), h(8, 12), 4, 2, 2, 1, 3700, 1);
  addConn(2, 3, h(8, 13), h(8, 19), 4, 2, 2, 1, 3600, 1);

  // Trip 5: PURPLE Metro first trip (daily) 06:00 -> 06:07 -> 06:14
  addConn(1, 2, h(6, 0), h(6, 7), 5, 2, 2, 1, 3700, 0);
  addConn(2, 3, h(6, 8), h(6, 14), 5, 2, 2, 1, 3600, 0);

  // Trip 6: PURPLE Metro after-midnight last trip (daily) 24:10 -> 24:17 -> 24:24
  addConn(1, 2, h(24, 10), h(24, 17), 6, 2, 2, 1, 3700, 0);
  addConn(2, 3, h(24, 18), h(24, 24), 6, 2, 2, 1, 3600, 0);

  // Trip 7: Holiday special BMTC-335E (svc_holiday: added 2026-12-25) 10:00 -> 10:25
  addConn(0, 4, h(10, 0), h(10, 25), 7, 0, 1, 0, 8500, 0);

  // Trip 8: BMTC-ORD slow direct bus (daily) 07:55 -> 08:50
  addConn(0, 5, h(7, 55), h(8, 50), 8, 3, 2, 0, 10500, 0);

  return {
    manifest: {
      feedVersion: 'simulated-6stop-v1',
      generatedAt: '2026-12-05T00:00:00Z',
      agencies: [
        {
          id: 'SIM_BMTC',
          name: 'Simulated BMTC',
          url: 'https://example.invalid/simulated-bmtc',
          downloadedAt: '2026-12-05T00:00:00Z',
          feedStart: '2026-12-01',
          feedEnd: '2027-12-01',
          licence: 'SIMULATED-TEST-ONLY',
          sha256: 'simulated',
          notes: 'Simulated 6-stop fixture for unit tests',
        },
      ],
      counts: {
        stops: 6,
        connections: fromStop.length,
        transfers: 4,
        routes: 4,
        trips: 9,
        services: 3,
      },
    },
    stops: [
      { id: 0, gtfsStopId: 'SIM_MAJ_BUS', name: 'Majestic Bus Stand', lat: 12.9767, lon: 77.5713, modes: ['bus'] },
      { id: 1, gtfsStopId: 'SIM_MAJ_MET', name: 'Majestic Metro', lat: 12.9756, lon: 77.5728, modes: ['metro'] },
      { id: 2, gtfsStopId: 'SIM_MGR_MET', name: 'MG Road Metro', lat: 12.9755, lon: 77.6066, modes: ['metro'] },
      { id: 3, gtfsStopId: 'SIM_IND_MET', name: 'Indiranagar Metro', lat: 12.9784, lon: 77.6387, modes: ['metro'] },
      { id: 4, gtfsStopId: 'SIM_IND_BUS', name: 'Indiranagar BDA Bus', lat: 12.979, lon: 77.64, modes: ['bus'] },
      { id: 5, gtfsStopId: 'SIM_DOM_BUS', name: 'Domlur Flyover', lat: 12.961, lon: 77.6387, modes: ['bus'] },
    ],
    connections: {
      fromStop,
      toStop,
      depSec,
      arrSec,
      tripIdx,
      routeIdx,
      serviceIdx,
      mode,
      distanceMeters,
      isFrequencyEstimate,
    },
    transfers: [
      { fromStop: 0, toStop: 1, distanceMeters: 180, walkSeconds: 144, bufferSeconds: 180 },
      { fromStop: 1, toStop: 0, distanceMeters: 180, walkSeconds: 144, bufferSeconds: 180 },
      { fromStop: 3, toStop: 4, distanceMeters: 160, walkSeconds: 128, bufferSeconds: 180 },
      { fromStop: 4, toStop: 3, distanceMeters: 160, walkSeconds: 128, bufferSeconds: 180 },
    ],
    services: [
      {
        serviceIdx: 0,
        gtfsServiceId: 'svc_weekday',
        startDate: '2026-12-01',
        endDate: '2027-12-01',
        weekdays: [true, true, true, true, true, false, false],
        addedDates: [],
        removedDates: ['2026-12-25'],
      },
      {
        serviceIdx: 1,
        gtfsServiceId: 'svc_holiday',
        startDate: '2026-12-01',
        endDate: '2027-12-01',
        weekdays: [false, false, false, false, false, false, false],
        addedDates: ['2026-12-25'],
        removedDates: [],
      },
      {
        serviceIdx: 2,
        gtfsServiceId: 'svc_daily',
        startDate: '2026-12-01',
        endDate: '2027-12-01',
        weekdays: [true, true, true, true, true, true, true],
        addedDates: [],
        removedDates: [],
      },
    ],
    routes: [
      { routeIdx: 0, gtfsRouteId: 'BMTC-335E', shortName: '335E', longName: 'Majestic - Indiranagar - Domlur', mode: 'bus', agencyId: 'SIM_BMTC' },
      { routeIdx: 1, gtfsRouteId: 'BMTC-201', shortName: '201', longName: 'Indiranagar - Domlur', mode: 'bus', agencyId: 'SIM_BMTC' },
      { routeIdx: 2, gtfsRouteId: 'METRO-PURPLE', shortName: 'Purple', longName: 'Majestic - Indiranagar', mode: 'metro', agencyId: 'SIM_BMRCL' },
      { routeIdx: 3, gtfsRouteId: 'BMTC-ORD', shortName: 'ORD-1', longName: 'Majestic - Domlur Direct', mode: 'bus', agencyId: 'SIM_BMTC' },
    ],
    trips: [
      { tripIdx: 0, gtfsTripId: 'T0', routeIdx: 0, serviceIdx: 0, headsign: 'Domlur' },
      { tripIdx: 1, gtfsTripId: 'T1', routeIdx: 0, serviceIdx: 0, headsign: 'Domlur' },
      { tripIdx: 2, gtfsTripId: 'T2', routeIdx: 1, serviceIdx: 2, headsign: 'Domlur' },
      { tripIdx: 3, gtfsTripId: 'T3', routeIdx: 1, serviceIdx: 2, headsign: 'Domlur' },
      { tripIdx: 4, gtfsTripId: 'T4', routeIdx: 2, serviceIdx: 2, headsign: 'Whitefield' },
      { tripIdx: 5, gtfsTripId: 'T5', routeIdx: 2, serviceIdx: 2, headsign: 'Whitefield' },
      { tripIdx: 6, gtfsTripId: 'T6', routeIdx: 2, serviceIdx: 2, headsign: 'Whitefield' },
      { tripIdx: 7, gtfsTripId: 'T7', routeIdx: 0, serviceIdx: 1, headsign: 'Indiranagar' },
      { tripIdx: 8, gtfsTripId: 'T8', routeIdx: 3, serviceIdx: 2, headsign: 'Domlur' },
    ],
    shapes: {
      'METRO-PURPLE': [
        { lat: 12.9756, lon: 77.5728 },
        { lat: 12.9755, lon: 77.6066 },
        { lat: 12.9784, lon: 77.6387 },
      ],
    },
  };
}

export function createFakeTransitBundle(): TransitBundle {
  return hydrateBundle(createFakeSerializedBundle());
}

/** Haversine distance in meters between two LatLon points. */
export function haversineMeters(a: LatLon, b: LatLon): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLon * sinLon;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

const MODE_SPEED_MPS: Record<DirectionsMode, number> = {
  walk: 1.25, // ~4.5 km/h
  cycle: 4.17, // ~15 km/h
  auto: 6.94, // ~25 km/h
  cab: 8.33, // ~30 km/h
  two_wheeler: 8.33, // ~30 km/h
};

/**
 * Deterministic SIMULATED DirectionsProvider for tests and offline dev.
 */
export function createMockDirectionsProvider(detourFactor = 1.3): DirectionsProvider {
  return {
    async getDirections({ from, to, mode }): Promise<DirectionsLeg | null> {
      const straight = haversineMeters(from, to);
      const distanceMeters = Math.round(straight * detourFactor);
      const speed = MODE_SPEED_MPS[mode];
      const durationSeconds = distanceMeters === 0 ? 0 : Math.max(1, Math.round(distanceMeters / speed));
      return {
        distanceMeters,
        durationSeconds,
        geometry: [from, to],
        source: 'routed_estimate',
      };
    },
  };
}
