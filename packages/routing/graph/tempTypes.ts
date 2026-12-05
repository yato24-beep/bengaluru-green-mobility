/**
 * Temporary copies of the frozen domain contracts from the SB_S2 Blueprint
 * (pages 20 and 36). Replace with imports from `packages/domain` once
 * Person E's `contracts-v1` PR is merged.
 */

export type LatLon = {
  lat: number;
  lon: number;
};

export type ISOString = string;

export type TransportMode =
  | 'bus'
  | 'metro'
  | 'walk'
  | 'cycle'
  | 'cab'
  | 'auto'
  | 'two_wheeler';

export type PlanRequest = {
  origin: { lat: number; lon: number; label: string };
  destination: { lat: number; lon: number; label: string };
  departAt: ISOString; // ISO timestamp in Asia/Kolkata (or with explicit offset)
  arriveBy?: ISOString;
  maxWalkMeters: number;
  maxTransfers: number;
  enabledModes: Array<TransportMode>;
  preference: number; // 0 = green, 1 = fast
};

export type RouteLeg = {
  mode: TransportMode;
  from: LatLon;
  to: LatLon;
  fromName?: string;
  toName?: string;
  departureAt: ISOString;
  arrivalAt: ISOString;
  durationSeconds: number;
  distanceMeters: number;
  co2eGrams: number;
  routeId?: string;
  tripId?: string;
  geometry: LatLon[];
  factorId?: string;
  factorVersion?: string;
  timeSource: 'scheduled' | 'frequency_estimate' | 'routed_estimate' | 'live';
};

export type DataQuality = {
  schedule: 'live' | 'static' | 'estimated' | 'stale';
  emissions: 'verified' | 'provisional' | 'missing';
  sourceVersion: string;
};

export type PlannedRoute = {
  id: string;
  label: 'Fastest' | 'Greenest' | 'Balanced' | 'Alternative';
  departureAt: ISOString;
  arrivalAt: ISOString;
  durationSeconds: number;
  distanceMeters: number;
  co2eGrams: number;
  transfers: number;
  walkMeters: number;
  estimatedFareINR?: number;
  legs: RouteLeg[];
  assumptions: string[];
  dataQuality: DataQuality;
};

export type EmissionFactor = {
  factorId: string;
  mode: RouteLeg['mode'];
  value: number | null;
  unit: 'gCO2e_per_vehicle_km' | 'gCO2e_per_passenger_km' | 'kWh_per_passenger_km';
  occupancyDefault?: number;
  boundary: 'operational' | 'lifecycle';
  sourceName: string;
  sourceUrl: string;
  validFrom: string;
  version: string;
  confidence: 'verified' | 'provisional' | 'missing';
};

export type CarbonResult = {
  co2eGrams: number | null;
  trace: string[];
  factorId: string;
  factorVersion: string;
  confidence: EmissionFactor['confidence'];
};

export type ApiError = {
  code: string;
  message: string;
  provider?: string;
  retryable: boolean;
};
