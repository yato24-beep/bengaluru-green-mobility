import type { LatLon, RouteLeg, TransportMode } from '../graph/tempTypes';

export type LabelStep = {
  mode: TransportMode;
  from: LatLon;
  to: LatLon;
  fromName?: string;
  toName?: string;
  depSec: number;
  arrSec: number;
  distanceMeters: number;
  co2eGrams: number;
  routeId?: string;
  tripId?: string;
  geometry: LatLon[];
  factorId?: string;
  factorVersion?: string;
  timeSource: RouteLeg['timeSource'];
};

/**
 * Compact search label using a parent pointer (no copied leg arrays).
 */
export type SearchLabel = {
  id: number;
  stopIdx: number; // -1 = origin, -2 = destination, >= 0 = bundle stop index
  arrivalSec: number;
  co2eGrams: number;
  transfers: number;
  walkMeters: number;
  /** Currently boarded trip index (-1 if on foot / not on a trip). */
  activeTripIdx: number;
  /** True once any bus/metro leg has been ridden (blocks private cycle/two_wheeler mid-journey). */
  hasUsedTransit: boolean;
  /** True if a frequency_estimate connection was used anywhere in this path. */
  hasFrequencyEstimate: boolean;
  parent: SearchLabel | null;
  step: LabelStep | null;
};

/**
 * Reconstructs ordered steps by walking parent pointers once at the destination.
 */
export function reconstructSteps(label: SearchLabel): LabelStep[] {
  const steps: LabelStep[] = [];
  let cur: SearchLabel | null = label;
  while (cur !== null) {
    if (cur.step !== null) {
      steps.push(cur.step);
    }
    cur = cur.parent;
  }
  steps.reverse();
  return steps;
}
