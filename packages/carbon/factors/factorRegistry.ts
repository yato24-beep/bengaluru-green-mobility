import type { EmissionFactor, TransportMode } from '../../routing/graph/tempTypes';

export type GridEmissionFactor = {
  gridFactorId: string;
  valueKgPerKwh: number | null;
  unit: 'kgCO2e_per_kWh';
  boundary: 'operational';
  sourceName: string;
  sourceUrl: string;
  validFrom: string;
  version: string;
  confidence: 'verified' | 'provisional' | 'missing';
};

export type FactorRegistry = {
  registryVersion: string;
  factors: Record<string, EmissionFactor>;
  defaultFactorByMode: Record<TransportMode, string>;
  gridFactor: GridEmissionFactor;
};

const SECONDARY_SOURCE_NAME = 'Carbon Khata (provisional secondary source; verify against CEA/ARAI/ICCT)';
const SECONDARY_SOURCE_URL = 'https://github.com/dofekrishna4-dev/carbon-khata';

export const DEFAULT_GRID_FACTOR: GridEmissionFactor = {
  gridFactorId: 'india_grid_cea_provisional_v1',
  valueKgPerKwh: 0.675,
  unit: 'kgCO2e_per_kWh',
  boundary: 'operational',
  sourceName: SECONDARY_SOURCE_NAME,
  sourceUrl: SECONDARY_SOURCE_URL,
  validFrom: '2026-12-05',
  version: '1.0-provisional',
  confidence: 'provisional',
};

export const DEFAULT_FACTOR_REGISTRY: FactorRegistry = {
  registryVersion: '2026.12.05-provisional-v1',
  gridFactor: DEFAULT_GRID_FACTOR,
  defaultFactorByMode: {
    bus: 'bmtc_bus_pax_v1',
    metro: 'namma_metro_kwh_v1',
    two_wheeler: 'petrol_two_wheeler_pax_v1',
    auto: 'cng_auto_pax_v1',
    cab: 'cab_pax_v1',
    walk: 'walk_operational_v1',
    cycle: 'cycle_operational_v1',
  },
  factors: {
    bmtc_bus_pax_v1: {
      factorId: 'bmtc_bus_pax_v1',
      mode: 'bus',
      value: 20,
      unit: 'gCO2e_per_passenger_km',
      boundary: 'operational',
      sourceName: SECONDARY_SOURCE_NAME,
      sourceUrl: SECONDARY_SOURCE_URL,
      validFrom: '2026-12-05',
      version: '1.0-provisional',
      confidence: 'provisional',
    },
    namma_metro_kwh_v1: {
      factorId: 'namma_metro_kwh_v1',
      mode: 'metro',
      value: 0.042,
      unit: 'kWh_per_passenger_km',
      boundary: 'operational',
      sourceName: SECONDARY_SOURCE_NAME,
      sourceUrl: SECONDARY_SOURCE_URL,
      validFrom: '2026-12-05',
      version: '1.0-provisional',
      confidence: 'provisional',
    },
    petrol_two_wheeler_pax_v1: {
      factorId: 'petrol_two_wheeler_pax_v1',
      mode: 'two_wheeler',
      value: 35,
      unit: 'gCO2e_per_passenger_km',
      boundary: 'operational',
      sourceName: SECONDARY_SOURCE_NAME,
      sourceUrl: SECONDARY_SOURCE_URL,
      validFrom: '2026-12-05',
      version: '1.0-provisional',
      confidence: 'provisional',
    },
    cng_auto_pax_v1: {
      factorId: 'cng_auto_pax_v1',
      mode: 'auto',
      value: 77,
      unit: 'gCO2e_per_passenger_km',
      boundary: 'operational',
      sourceName: SECONDARY_SOURCE_NAME,
      sourceUrl: SECONDARY_SOURCE_URL,
      validFrom: '2026-12-05',
      version: '1.0-provisional',
      confidence: 'provisional',
    },
    cab_pax_v1: {
      factorId: 'cab_pax_v1',
      mode: 'cab',
      value: 93,
      unit: 'gCO2e_per_passenger_km',
      boundary: 'operational',
      sourceName: SECONDARY_SOURCE_NAME,
      sourceUrl: SECONDARY_SOURCE_URL,
      validFrom: '2026-12-05',
      version: '1.0-provisional',
      confidence: 'provisional',
    },
    walk_operational_v1: {
      factorId: 'walk_operational_v1',
      mode: 'walk',
      value: 0,
      unit: 'gCO2e_per_passenger_km',
      boundary: 'operational',
      sourceName: 'Operational tailpipe boundary (lifecycle excluded)',
      sourceUrl: 'https://cea.nic.in',
      validFrom: '2026-12-05',
      version: '1.0-verified',
      confidence: 'verified',
    },
    cycle_operational_v1: {
      factorId: 'cycle_operational_v1',
      mode: 'cycle',
      value: 0,
      unit: 'gCO2e_per_passenger_km',
      boundary: 'operational',
      sourceName: 'Operational tailpipe boundary (lifecycle excluded)',
      sourceUrl: 'https://cea.nic.in',
      validFrom: '2026-12-05',
      version: '1.0-verified',
      confidence: 'verified',
    },
    // Example unsourced factor slot (kept as null/missing until sourced)
    ev_auto_unsourced_v1: {
      factorId: 'ev_auto_unsourced_v1',
      mode: 'auto',
      value: null,
      unit: 'kWh_per_passenger_km',
      boundary: 'operational',
      sourceName: 'REPLACE_WITH_VERIFIED_SOURCE',
      sourceUrl: '',
      validFrom: '2026-12-05',
      version: '0.0-missing',
      confidence: 'missing',
    },
  },
};

export function getFactorForMode(
  mode: TransportMode,
  factorId?: string,
  registry: FactorRegistry = DEFAULT_FACTOR_REGISTRY
): EmissionFactor | undefined {
  const id = factorId ?? registry.defaultFactorByMode[mode];
  return registry.factors[id];
}
