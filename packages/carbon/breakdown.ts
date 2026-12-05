import type { CarbonResult, PlannedRoute, RouteLeg } from '../routing/graph/tempTypes';
import { calculateLegEmissions } from './calculate';
import { DEFAULT_FACTOR_REGISTRY, type FactorRegistry } from './factors/factorRegistry';

export type TripCarbonBreakdown = {
  totalCo2eGrams: number | null;
  confidence: 'verified' | 'provisional' | 'missing';
  missingFactorIds: string[];
  legs: Array<{
    mode: RouteLeg['mode'];
    distanceMeters: number;
    result: CarbonResult;
  }>;
};

export function calculateTripCarbonBreakdown(
  legs: Array<{ mode: RouteLeg['mode']; distanceMeters: number; factorId?: string; occupancy?: number }>,
  registry: FactorRegistry = DEFAULT_FACTOR_REGISTRY
): TripCarbonBreakdown {
  const legResults: TripCarbonBreakdown['legs'] = [];
  const missingFactorIds: string[] = [];
  let total = 0;
  let hasProvisional = false;

  for (const leg of legs) {
    const result = calculateLegEmissions(
      leg.mode,
      leg.distanceMeters,
      leg.factorId,
      leg.occupancy,
      registry
    );
    legResults.push({ mode: leg.mode, distanceMeters: leg.distanceMeters, result });
    if (result.co2eGrams === null || result.confidence === 'missing') {
      missingFactorIds.push(result.factorId);
    } else {
      total += result.co2eGrams;
      if (result.confidence === 'provisional') hasProvisional = true;
    }
  }

  if (missingFactorIds.length > 0) {
    return {
      totalCo2eGrams: null,
      confidence: 'missing',
      missingFactorIds,
      legs: legResults,
    };
  }

  return {
    totalCo2eGrams: Math.round(total * 100) / 100,
    confidence: hasProvisional ? 'provisional' : 'verified',
    missingFactorIds: [],
    legs: legResults,
  };
}

export type CarbonTradeoffComparison = {
  extraCo2eGrams: number;
  minutesSaved: number;
  summaryText: string;
};

/**
 * Formats '+X g CO2e for Y minutes saved' against the greenest reference route.
 */
export function compareRouteAgainstGreenest(
  selected: Pick<PlannedRoute, 'co2eGrams' | 'durationSeconds'>,
  greenest: Pick<PlannedRoute, 'co2eGrams' | 'durationSeconds'>
): CarbonTradeoffComparison {
  const extraCo2eGrams = Math.round((selected.co2eGrams - greenest.co2eGrams) * 100) / 100;
  const minutesSaved = Math.round(((greenest.durationSeconds - selected.durationSeconds) / 60) * 10) / 10;
  const sign = extraCo2eGrams >= 0 ? '+' : '';
  const summaryText = `${sign}${Math.round(extraCo2eGrams)} g CO2e for ${minutesSaved} minutes saved`;
  return { extraCo2eGrams, minutesSaved, summaryText };
}
