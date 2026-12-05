import type { LatLon, TransportMode } from './tempTypes';

/**
 * Proposed transit bundle format for Person B (`apps/web/public/data/bengaluru/`).
 * Designed for <200 MB memory: integer IDs, CSR-indexed stop connections,
 * and typed arrays sorted by departure time per stop.
 */

export type TransitModeCode = 0 | 1; // 0 = bus, 1 = metro

export const MODE_FROM_CODE: Record<TransitModeCode, 'bus' | 'metro'> = {
  0: 'bus',
  1: 'metro',
};

export const CODE_FROM_MODE: Record<'bus' | 'metro', TransitModeCode> = {
  bus: 0,
  metro: 1,
};

export type AgencyManifestEntry = {
  id: string;
  name: string;
  url: string;
  downloadedAt: string;
  feedStart: string; // YYYY-MM-DD
  feedEnd: string; // YYYY-MM-DD
  licence: string;
  sha256: string;
  notes?: string;
};

export type BundleManifest = {
  feedVersion: string;
  generatedAt: string;
  agencies: AgencyManifestEntry[];
  counts: {
    stops: number;
    connections: number;
    transfers: number;
    routes: number;
    trips: number;
    services: number;
  };
};

export type StopRecord = {
  id: number; // Dense integer index 0..stops.length-1
  gtfsStopId: string;
  name: string;
  lat: number;
  lon: number;
  modes: Array<'bus' | 'metro'>;
};

export type WalkTransfer = {
  fromStop: number;
  toStop: number;
  distanceMeters: number;
  walkSeconds: number;
  bufferSeconds: number;
};

export type ServiceCalendarEntry = {
  serviceIdx: number;
  gtfsServiceId: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  /** [Mon, Tue, Wed, Thu, Fri, Sat, Sun] */
  weekdays: [boolean, boolean, boolean, boolean, boolean, boolean, boolean];
  /** Dates added via calendar_dates.txt (exception_type = 1) */
  addedDates: string[];
  /** Dates removed via calendar_dates.txt (exception_type = 2) */
  removedDates: string[];
};

export type RouteMetadata = {
  routeIdx: number;
  gtfsRouteId: string;
  shortName: string;
  longName: string;
  mode: 'bus' | 'metro';
  agencyId: string;
};

export type TripMetadata = {
  tripIdx: number;
  gtfsTripId: string;
  routeIdx: number;
  serviceIdx: number;
  headsign?: string;
};

/**
 * Columnar connection table stored in TypedArrays.
 * Connections MUST be sorted by (fromStop ascending, depSec ascending).
 * `stopConnStart[s] .. stopConnEnd[s]` gives the slice for stop `s`.
 */
export type ConnectionTable = {
  length: number;
  stopConnStart: Int32Array;
  stopConnEnd: Int32Array;
  fromStop: Int32Array;
  toStop: Int32Array;
  depSec: Int32Array; // Seconds since service-day 00:00 (can exceed 86400)
  arrSec: Int32Array;
  tripIdx: Int32Array;
  routeIdx: Int32Array;
  serviceIdx: Int32Array;
  mode: Uint8Array; // 0 = bus, 1 = metro
  distanceMeters: Int32Array;
  isFrequencyEstimate: Uint8Array; // 0 = scheduled, 1 = frequency_estimate
};

export type TransitBundle = {
  manifest: BundleManifest;
  stops: StopRecord[];
  connections: ConnectionTable;
  transfersByStop: WalkTransfer[][];
  services: ServiceCalendarEntry[];
  routes: RouteMetadata[];
  trips: TripMetadata[];
  shapes: Record<string, LatLon[]>;
};

/**
 * JSON-friendly representation emitted by Person B's build scripts.
 * Converted to `TransitBundle` (TypedArrays) on load.
 */
export type SerializedTransitBundle = {
  manifest: BundleManifest;
  stops: StopRecord[];
  connections: {
    fromStop: number[];
    toStop: number[];
    depSec: number[];
    arrSec: number[];
    tripIdx: number[];
    routeIdx: number[];
    serviceIdx: number[];
    mode: TransitModeCode[];
    distanceMeters: number[];
    isFrequencyEstimate: number[];
  };
  transfers: WalkTransfer[];
  services: ServiceCalendarEntry[];
  routes: RouteMetadata[];
  trips: TripMetadata[];
  shapes: Record<string, LatLon[]>;
};

/**
 * Hydrates a compact JSON bundle into TypedArrays and CSR stop offsets.
 * Expects connections to be sorted by (fromStop, depSec); sorts if needed.
 */
export function hydrateBundle(raw: SerializedTransitBundle): TransitBundle {
  const stopCount = raw.stops.length;
  const n = raw.connections.fromStop.length;

  // Build index order sorted by (fromStop, depSec)
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => {
    const fsDiff = raw.connections.fromStop[a]! - raw.connections.fromStop[b]!;
    if (fsDiff !== 0) return fsDiff;
    return raw.connections.depSec[a]! - raw.connections.depSec[b]!;
  });

  const fromStop = new Int32Array(n);
  const toStop = new Int32Array(n);
  const depSec = new Int32Array(n);
  const arrSec = new Int32Array(n);
  const tripIdx = new Int32Array(n);
  const routeIdx = new Int32Array(n);
  const serviceIdx = new Int32Array(n);
  const mode = new Uint8Array(n);
  const distanceMeters = new Int32Array(n);
  const isFrequencyEstimate = new Uint8Array(n);

  const stopConnStart = new Int32Array(stopCount).fill(0);
  const stopConnEnd = new Int32Array(stopCount).fill(0);

  for (let i = 0; i < n; i++) {
    const src = order[i]!;
    const fs = raw.connections.fromStop[src]!;
    fromStop[i] = fs;
    toStop[i] = raw.connections.toStop[src]!;
    depSec[i] = raw.connections.depSec[src]!;
    arrSec[i] = raw.connections.arrSec[src]!;
    tripIdx[i] = raw.connections.tripIdx[src]!;
    routeIdx[i] = raw.connections.routeIdx[src]!;
    serviceIdx[i] = raw.connections.serviceIdx[src]!;
    mode[i] = raw.connections.mode[src]!;
    distanceMeters[i] = raw.connections.distanceMeters[src]!;
    isFrequencyEstimate[i] = raw.connections.isFrequencyEstimate[src]!;
  }

  // Compute CSR start/end ranges per stop
  let cursor = 0;
  for (let s = 0; s < stopCount; s++) {
    stopConnStart[s] = cursor;
    while (cursor < n && fromStop[cursor]! === s) {
      cursor++;
    }
    stopConnEnd[s] = cursor;
  }

  const transfersByStop: WalkTransfer[][] = Array.from({ length: stopCount }, () => []);
  for (const t of raw.transfers) {
    if (t.fromStop >= 0 && t.fromStop < stopCount) {
      transfersByStop[t.fromStop]!.push(t);
    }
  }

  return {
    manifest: raw.manifest,
    stops: raw.stops,
    connections: {
      length: n,
      stopConnStart,
      stopConnEnd,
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
    transfersByStop,
    services: raw.services,
    routes: raw.routes,
    trips: raw.trips,
    shapes: raw.shapes,
  };
}

/**
 * Injected interface for road and walking directions (ORS/Valhalla in production,
 * deterministic mock in tests/offline dev). No API keys live in routing code.
 */
export type DirectionsMode = Exclude<TransportMode, 'bus' | 'metro'>;

export type DirectionsRequest = {
  from: LatLon;
  to: LatLon;
  mode: DirectionsMode;
};

export type DirectionsLeg = {
  distanceMeters: number;
  durationSeconds: number;
  geometry: LatLon[];
  source: 'routed_estimate';
};

export interface DirectionsProvider {
  getDirections(request: DirectionsRequest): Promise<DirectionsLeg | null>;
}
