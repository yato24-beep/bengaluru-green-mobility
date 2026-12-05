import type { CarbonResult, TransportMode } from '../routing/graph/tempTypes';
import {
  DEFAULT_FACTOR_REGISTRY,
  getFactorForMode,
  type FactorRegistry,
} from './factors/factorRegistry';

/**
 * Calculates operational CO2e grams for a single leg with a full calculation trace.
 * Never invents numbers: if the factor (or grid factor for electric modes) is null
 * or has confidence 'missing', returns co2eGrams: null and confidence: 'missing'.
 */
export function calculateLegEmissions(
  mode: TransportMode,
  distanceMeters: number,
  factorId?: string,
  occupancyOverride?: number,
  registry: FactorRegistry = DEFAULT_FACTOR_REGISTRY
): CarbonResult {
  const resolvedId = factorId ?? registry.defaultFactorByMode[mode];
  const factor = getFactorForMode(mode, resolvedId, registry);

  if (!factor) {
    return {
      co2eGrams: null,
      trace: [`Factor '${resolvedId}' for mode '${mode}' not found in registry.`],
      factorId: resolvedId,
      factorVersion: 'missing',
      confidence: 'missing',
    };
  }

  if (factor.mode !== mode) {
    return {
      co2eGrams: null,
      trace: [
        `Factor '${factor.factorId}' is for mode '${factor.mode}', cannot apply to '${mode}'.`,
      ],
      factorId: factor.factorId,
      factorVersion: factor.version,
      confidence: 'missing',
    };
  }

  if (distanceMeters < 0 || !Number.isFinite(distanceMeters)) {
    return {
      co2eGrams: null,
      trace: [`Invalid distanceMeters (${distanceMeters}) for leg.`],
      factorId: factor.factorId,
      factorVersion: factor.version,
      confidence: 'missing',
    };
  }

  if (factor.value === null || factor.confidence === 'missing') {
    return {
      co2eGrams: null,
      trace: [
        `Factor '${factor.factorId}' (${mode}) has missing value; returning null (not 0).`,
      ],
      factorId: factor.factorId,
      factorVersion: factor.version,
      confidence: 'missing',
    };
  }

  const km = distanceMeters / 1000;

  if (factor.unit === 'gCO2e_per_passenger_km') {
    const co2eGrams = roundGrams(km * factor.value);
    return {
      co2eGrams,
      trace: [
        `mode=${mode}, distance=${km.toFixed(3)} km`,
        `formula: ${km.toFixed(3)} km * ${factor.value} gCO2e/pax-km = ${co2eGrams.toFixed(2)} g CO2e`,
        `boundary=${factor.boundary}, source=${factor.sourceName} (${factor.version}, ${factor.confidence})`,
      ],
      factorId: factor.factorId,
      factorVersion: factor.version,
      confidence: factor.confidence,
    };
  }

  if (factor.unit === 'gCO2e_per_vehicle_km') {
    const occupancy = occupancyOverride ?? factor.occupancyDefault;
    if (!occupancy || occupancy <= 0) {
      return {
        co2eGrams: null,
        trace: [
          `Vehicle-km factor '${factor.factorId}' requires positive occupancy (got ${occupancy}).`,
        ],
        factorId: factor.factorId,
        factorVersion: factor.version,
        confidence: 'missing',
      };
    }
    const co2eGrams = roundGrams((km * factor.value) / occupancy);
    return {
      co2eGrams,
      trace: [
        `mode=${mode}, distance=${km.toFixed(3)} km, occupancy=${occupancy}`,
        `formula: (${km.toFixed(3)} km * ${factor.value} gCO2e/veh-km) / ${occupancy} = ${co2eGrams.toFixed(2)} g CO2e`,
        `boundary=${factor.boundary}, source=${factor.sourceName} (${factor.version}, ${factor.confidence})`,
      ],
      factorId: factor.factorId,
      factorVersion: factor.version,
      confidence: factor.confidence,
    };
  }

  // kWh_per_passenger_km: multiply by CEA/grid kgCO2e/kWh * 1000
  const grid = registry.gridFactor;
  if (grid.valueKgPerKwh === null || grid.confidence === 'missing') {
    return {
      co2eGrams: null,
      trace: [
        `Grid factor '${grid.gridFactorId}' is missing; cannot compute electric mode '${mode}'.`,
      ],
      factorId: factor.factorId,
      factorVersion: factor.version,
      confidence: 'missing',
    };
  }

  const co2eGrams = roundGrams(km * factor.value * grid.valueKgPerKwh * 1000);
  const combinedConfidence =
    factor.confidence === 'provisional' || grid.confidence === 'provisional'
      ? 'provisional'
      : 'verified';

  return {
    co2eGrams,
    trace: [
      `mode=${mode}, distance=${km.toFixed(3)} km`,
      `formula: ${km.toFixed(3)} km * ${factor.value} kWh/pax-km * ${grid.valueKgPerKwh} kgCO2e/kWh * 1000 = ${co2eGrams.toFixed(2)} g CO2e`,
      `factor=${factor.factorId} (${factor.version}), grid=${grid.gridFactorId} (${grid.version})`,
      `boundary=${factor.boundary}, confidence=${combinedConfidence}`,
    ],
    factorId: factor.factorId,
    factorVersion: `${factor.version}+${grid.version}`,
    confidence: combinedConfidence,
  };
}

function roundGrams(value: number): number {
  return Math.round(value * 100) / 100;
}
