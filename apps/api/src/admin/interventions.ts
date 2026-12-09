import type { GapsResponse } from '@zephyr/shared';
import { model } from '../config/model.js';

export interface StopProximity {
  nearestBusM: number | null;
  nearestMetroM: number | null;
  busHeadwayMin: number | null;
  metroHeadwayMin: number | null;
}

export type Intervention = GapsResponse['gaps'][number]['intervention'];

/**
 * Rule engine for transit gaps (design Section 14.1). The suggested intervention
 * follows from the measured stop distance and service frequency, and each branch
 * states the number that triggered it. Order matters:
 *   1. nothing within serving distance        -> new route
 *   2. service exists, but beyond a walk      -> first/last mile
 *   3. stop within a walk, but infrequent     -> higher frequency
 *   4. stop close and frequent, still unused  -> service coverage (where it goes)
 */
export function chooseIntervention(
  near: StopProximity,
  hasNetwork: boolean,
): { intervention: Intervention; reason: string } {
  const cfg = model.admin;
  if (!hasNetwork) {
    return {
      intervention: 'new_route',
      reason: 'Transit network data is not loaded for this area, so no service can be confirmed.',
    };
  }

  const bus = near.nearestBusM;
  const metro = near.nearestMetroM;
  const busHeadway = near.busHeadwayMin;
  const metroHeadway = near.metroHeadwayMin;

  const busServed = bus !== null && bus <= cfg.noTransitBusM.value;
  const metroServed = metro !== null && metro <= cfg.noTransitMetroM.value;
  if (!busServed && !metroServed) {
    return {
      intervention: 'new_route',
      reason: `No bus stop within ${cfg.noTransitBusM.value} m and no metro station within ${cfg.noTransitMetroM.value} m, so the area has no usable service.`,
    };
  }

  const busWalkable = bus !== null && bus <= cfg.busWalkM.value;
  const metroWalkable = metro !== null && metro <= cfg.metroWalkM.value;
  if (!busWalkable && !metroWalkable) {
    const parts: string[] = [];
    if (bus !== null) parts.push(`the nearest bus stop is ${bus} m away`);
    if (metro !== null) parts.push(`the nearest metro station is ${metro} m away`);
    return {
      intervention: 'first_last_mile',
      reason: `Service exists, but not within a comfortable walk: ${parts.join(' and ')}.`,
    };
  }

  const busFrequent = busWalkable && busHeadway !== null && busHeadway <= cfg.frequentBusMin.value;
  const metroFrequent =
    metroWalkable && metroHeadway !== null && metroHeadway <= cfg.frequentMetroMin.value;

  if (!busFrequent && !metroFrequent) {
    const detail: string[] = [];
    if (busWalkable && busHeadway !== null) {
      detail.push(`buses at the stop ${bus} m away run about every ${Math.round(busHeadway)} min`);
    }
    if (metroWalkable && metroHeadway !== null) {
      detail.push(`metro trains at the station ${metro} m away run about every ${Math.round(metroHeadway)} min`);
    }
    return {
      intervention: 'higher_frequency',
      reason: `A stop is within walking distance, but service is infrequent: ${
        detail.join('; ') || 'the median headway is above the frequent-service threshold'
      }.`,
    };
  }

  const served = busFrequent
    ? `a bus stop ${bus} m away runs about every ${Math.round(busHeadway ?? 0)} min`
    : `a metro station ${metro} m away runs about every ${Math.round(metroHeadway ?? 0)} min`;
  return {
    intervention: 'service_coverage',
    reason: `Transit is close and frequent (${served}), so the barrier is where those services go, not how often they run: journeys here still ended up in a car.`,
  };
}
