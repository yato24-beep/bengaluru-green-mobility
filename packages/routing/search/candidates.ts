import { calculateLegEmissions } from '../../carbon/calculate';
import { DEFAULT_FACTOR_REGISTRY, type FactorRegistry } from '../../carbon/factors/factorRegistry';
import type { DirectionsProvider } from '../graph/bundle.types';
import { ROUTING_CAPS } from '../graph/config';
import type { DataQuality, PlanRequest, PlannedRoute, RouteLeg } from '../graph/tempTypes';
import { formatKolkataIso, type KolkataTimeContext } from './calendarWindow';
import type { LabelStep } from './label';

export type RawRouteCandidate = {
  durationSeconds: number;
  co2eGrams: number;
  transfers: number;
  walkMeters: number;
  distanceMeters: number;
  hasFrequencyEstimate: boolean;
  hasRoutedEstimate: boolean;
  hasScheduled: boolean;
  steps: LabelStep[];
};

const ROAD_MODES = ['cycle', 'auto', 'cab', 'two_wheeler'] as const;

/**
 * Generates direct road / cycle comparison candidates via the injected DirectionsProvider.
 */
export async function buildRoadCandidates(
  request: PlanRequest,
  departSec: number,
  directionsProvider: DirectionsProvider,
  registry: FactorRegistry = DEFAULT_FACTOR_REGISTRY
): Promise<{ candidates: RawRouteCandidate[]; excludedMissingFactors: string[] }> {
  const enabledSet = new Set(request.enabledModes);
  const candidates: RawRouteCandidate[] = [];
  const excludedMissingFactors: string[] = [];

  for (const mode of ROAD_MODES) {
    if (!enabledSet.has(mode)) continue;

    const leg = await directionsProvider.getDirections({
      from: request.origin,
      to: request.destination,
      mode,
    });
    if (!leg) continue;

    const carbon = calculateLegEmissions(mode, leg.distanceMeters, undefined, undefined, registry);
    if (carbon.co2eGrams === null || carbon.confidence === 'missing') {
      excludedMissingFactors.push(carbon.factorId);
      continue;
    }

    candidates.push({
      durationSeconds: leg.durationSeconds,
      co2eGrams: carbon.co2eGrams,
      transfers: 0,
      walkMeters: 0,
      distanceMeters: leg.distanceMeters,
      hasFrequencyEstimate: false,
      hasRoutedEstimate: true,
      hasScheduled: false,
      steps: [
        {
          mode,
          from: request.origin,
          to: request.destination,
          fromName: request.origin.label,
          toName: request.destination.label,
          depSec: departSec,
          arrSec: departSec + leg.durationSeconds,
          distanceMeters: leg.distanceMeters,
          co2eGrams: carbon.co2eGrams,
          geometry: leg.geometry,
          factorId: carbon.factorId,
          factorVersion: carbon.factorVersion,
          timeSource: 'routed_estimate',
        },
      ],
    });
  }

  return { candidates, excludedMissingFactors };
}

/**
 * Keeps only Pareto-optimal candidates over (durationSeconds, co2eGrams, transfers, walkMeters).
 */
export function filterParetoCandidates(candidates: RawRouteCandidate[]): RawRouteCandidate[] {
  const nonDominated: RawRouteCandidate[] = [];

  for (const cand of candidates) {
    let dominated = false;
    for (const other of candidates) {
      if (other === cand) continue;
      const noWorse =
        other.durationSeconds <= cand.durationSeconds &&
        other.co2eGrams <= cand.co2eGrams &&
        other.transfers <= cand.transfers &&
        other.walkMeters <= cand.walkMeters;
      const strictlyBetter =
        other.durationSeconds < cand.durationSeconds ||
        other.co2eGrams < cand.co2eGrams ||
        other.transfers < cand.transfers ||
        other.walkMeters < cand.walkMeters;
      if (noWorse && strictlyBetter) {
        dominated = true;
        break;
      }
    }
    if (!dominated) {
      // Deduplicate identical (duration, co2e, transfers, walkMeters)
      const dup = nonDominated.some(
        (x) =>
          x.durationSeconds === cand.durationSeconds &&
          x.co2eGrams === cand.co2eGrams &&
          x.transfers === cand.transfers &&
          x.walkMeters === cand.walkMeters
      );
      if (!dup) nonDominated.push(cand);
    }
  }

  return nonDominated;
}

/**
 * Documented maximum-detour rule:
 * Drops candidates that take > `MAX_DETOUR_MULTIPLIER` (2.5x) AND > `MAX_DETOUR_EXTRA_SECONDS`
 * (30 min) longer than a faster option while saving less than 50 g CO2e compared to it,
 * preventing absurd detours (e.g. 95 min to save 5 g over a 15 min metro route).
 */
export function pruneAbsurdDetours(candidates: RawRouteCandidate[]): {
  kept: RawRouteCandidate[];
  prunedCount: number;
} {
  if (candidates.length <= 1) return { kept: candidates, prunedCount: 0 };

  const MIN_SIGNIFICANT_SAVINGS_G = 50;

  const kept = candidates.filter((c) => {
    for (const f of candidates) {
      if (f === c) continue;
      const isMuchSlower =
        c.durationSeconds > f.durationSeconds * ROUTING_CAPS.MAX_DETOUR_MULTIPLIER &&
        c.durationSeconds - f.durationSeconds > ROUTING_CAPS.MAX_DETOUR_EXTRA_SECONDS;
      const co2Savings = f.co2eGrams - c.co2eGrams;
      if (isMuchSlower && co2Savings < MIN_SIGNIFICANT_SAVINGS_G) {
        return false;
      }
    }
    return true;
  });

  return {
    kept: kept.length > 0 ? kept : candidates,
    prunedCount: candidates.length - (kept.length > 0 ? kept.length : candidates.length),
  };
}

/**
 * Merges consecutive transit connections sharing the same `tripId` into a single leg
 * (summing distance & CO2, keeping first departure, last arrival, and full geometry).
 */
export function mergeConsecutiveTripLegs(steps: LabelStep[]): LabelStep[] {
  if (steps.length <= 1) return steps;
  const merged: LabelStep[] = [];

  for (const step of steps) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.tripId !== undefined &&
      prev.tripId === step.tripId &&
      prev.mode === step.mode &&
      (step.mode === 'bus' || step.mode === 'metro')
    ) {
      const lastGeom = prev.geometry[prev.geometry.length - 1];
      const firstNew = step.geometry[0];
      const skipFirst =
        lastGeom &&
        firstNew &&
        lastGeom.lat === firstNew.lat &&
        lastGeom.lon === firstNew.lon;

      merged[merged.length - 1] = {
        ...prev,
        to: step.to,
        toName: step.toName,
        arrSec: step.arrSec,
        distanceMeters: prev.distanceMeters + step.distanceMeters,
        co2eGrams: Math.round((prev.co2eGrams + step.co2eGrams) * 100) / 100,
        geometry: skipFirst
          ? [...prev.geometry, ...step.geometry.slice(1)]
          : [...prev.geometry, ...step.geometry],
        timeSource:
          prev.timeSource === 'frequency_estimate' || step.timeSource === 'frequency_estimate'
            ? 'frequency_estimate'
            : prev.timeSource,
      };
    } else {
      merged.push(step);
    }
  }

  return merged;
}

/**
 * Assigns primary labels (Greenest > Fastest > Balanced) and records secondary
 * qualifying labels in `assumptions[]` so the contract's single `label` field is preserved.
 */
export function labelAndFormatRoutes(
  rawCandidates: RawRouteCandidate[],
  timeCtx: KolkataTimeContext,
  departSec: number,
  feedVersion: string,
  excludedMissingFactors: string[],
  capExceeded = false
): PlannedRoute[] {
  const { kept: candidates, prunedCount } = pruneAbsurdDetours(rawCandidates);
  if (candidates.length === 0) return [];

  let greenestIdx = 0;
  let fastestIdx = 0;
  let minDur = candidates[0]!.durationSeconds;
  let maxDur = candidates[0]!.durationSeconds;
  let minCo2 = candidates[0]!.co2eGrams;
  let maxCo2 = candidates[0]!.co2eGrams;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    if (
      c.co2eGrams < candidates[greenestIdx]!.co2eGrams ||
      (c.co2eGrams === candidates[greenestIdx]!.co2eGrams &&
        c.durationSeconds < candidates[greenestIdx]!.durationSeconds)
    ) {
      greenestIdx = i;
    }
    if (
      c.durationSeconds < candidates[fastestIdx]!.durationSeconds ||
      (c.durationSeconds === candidates[fastestIdx]!.durationSeconds &&
        c.co2eGrams < candidates[fastestIdx]!.co2eGrams)
    ) {
      fastestIdx = i;
    }
    if (c.durationSeconds < minDur) minDur = c.durationSeconds;
    if (c.durationSeconds > maxDur) maxDur = c.durationSeconds;
    if (c.co2eGrams < minCo2) minCo2 = c.co2eGrams;
    if (c.co2eGrams > maxCo2) maxCo2 = c.co2eGrams;
  }

  const durSpan = maxDur - minDur;
  const co2Span = maxCo2 - minCo2;

  let balancedIdx = 0;
  let bestBalancedScore = Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    const normDur = durSpan > 0 ? (c.durationSeconds - minDur) / durSpan : 0;
    const normCo2 = co2Span > 0 ? (c.co2eGrams - minCo2) / co2Span : 0;
    const score = normDur + normCo2;
    if (score < bestBalancedScore) {
      bestBalancedScore = score;
      balancedIdx = i;
    }
  }

  const routes: PlannedRoute[] = candidates.map((c, idx) => {
    const qualifying: Array<'Greenest' | 'Fastest' | 'Balanced'> = [];
    if (idx === greenestIdx) qualifying.push('Greenest');
    if (idx === fastestIdx) qualifying.push('Fastest');
    if (idx === balancedIdx) qualifying.push('Balanced');

    const primaryLabel: PlannedRoute['label'] = qualifying[0] ?? 'Alternative';
    const extraRoles = qualifying.slice(1);

    const mergedSteps = mergeConsecutiveTripLegs(c.steps);
    const legs: RouteLeg[] = mergedSteps.map((s) => ({
      mode: s.mode,
      from: s.from,
      to: s.to,
      fromName: s.fromName,
      toName: s.toName,
      departureAt: formatKolkataIso(timeCtx.midnightEpochMs, s.depSec),
      arrivalAt: formatKolkataIso(timeCtx.midnightEpochMs, s.arrSec),
      durationSeconds: s.arrSec - s.depSec,
      distanceMeters: s.distanceMeters,
      co2eGrams: s.co2eGrams,
      routeId: s.routeId,
      tripId: s.tripId,
      geometry: s.geometry,
      factorId: s.factorId,
      factorVersion: s.factorVersion,
      timeSource: s.timeSource,
    }));

    const assumptions: string[] = [
      'Operational tailpipe/grid emissions only; lifecycle impacts excluded.',
    ];
    if (capExceeded) {
      assumptions.push(
        'Warning: Search expansion cap reached; transit results may be incomplete.'
      );
    }
    if (prunedCount > 0) {
      assumptions.push(
        `Pruned ${prunedCount} extreme-detour option(s) exceeding ${ROUTING_CAPS.MAX_DETOUR_MULTIPLIER}x fastest duration and +${ROUTING_CAPS.MAX_DETOUR_EXTRA_SECONDS / 60} min.`
      );
    }
    if (extraRoles.length > 0) {
      assumptions.push(`Also qualifies as: ${extraRoles.join(', ')}.`);
    }
    if (c.hasFrequencyEstimate) {
      assumptions.push('Contains frequency_estimate transit leg.');
    }
    if (c.hasRoutedEstimate) {
      assumptions.push('Road/walk durations are routed estimates (not live traffic).');
    }
    if (excludedMissingFactors.length > 0) {
      assumptions.push(
        `Excluded mode(s) with missing emission factors: ${excludedMissingFactors.join(', ')}.`
      );
    }

    const scheduleQuality: DataQuality['schedule'] = c.hasScheduled
      ? c.hasFrequencyEstimate
        ? 'estimated'
        : 'static'
      : 'estimated';

    const firstDepSec = c.steps[0]?.depSec ?? departSec;
    const lastArrSec = c.steps[c.steps.length - 1]?.arrSec ?? departSec + c.durationSeconds;

    return {
      id: `route-${idx + 1}-${primaryLabel.toLowerCase()}`,
      label: primaryLabel,
      departureAt: formatKolkataIso(timeCtx.midnightEpochMs, firstDepSec),
      arrivalAt: formatKolkataIso(timeCtx.midnightEpochMs, lastArrSec),
      durationSeconds: c.durationSeconds,
      distanceMeters: c.distanceMeters,
      co2eGrams: Math.round(c.co2eGrams * 100) / 100,
      transfers: c.transfers,
      walkMeters: c.walkMeters,
      legs,
      assumptions,
      dataQuality: {
        schedule: scheduleQuality,
        emissions: 'provisional',
        sourceVersion: feedVersion,
      },
    };
  });

  // Sort: Greenest, Balanced, Fastest, Alternative
  const orderRank: Record<PlannedRoute['label'], number> = {
    Greenest: 0,
    Balanced: 1,
    Fastest: 2,
    Alternative: 3,
  };
  routes.sort((a, b) => orderRank[a.label] - orderRank[b.label] || a.co2eGrams - b.co2eGrams);
  return routes;
}

/**
 * Selects a route from already-computed candidates using `preference` in [0, 1]
 * (0 = greenest, 1 = fastest). Never invents new routes.
 */
export function selectRouteByPreference(
  routes: PlannedRoute[],
  preference: number
): PlannedRoute | undefined {
  if (routes.length === 0) return undefined;
  const p = Math.max(0, Math.min(1, preference));

  let minDur = routes[0]!.durationSeconds;
  let maxDur = routes[0]!.durationSeconds;
  let minCo2 = routes[0]!.co2eGrams;
  let maxCo2 = routes[0]!.co2eGrams;

  for (const r of routes) {
    if (r.durationSeconds < minDur) minDur = r.durationSeconds;
    if (r.durationSeconds > maxDur) maxDur = r.durationSeconds;
    if (r.co2eGrams < minCo2) minCo2 = r.co2eGrams;
    if (r.co2eGrams > maxCo2) maxCo2 = r.co2eGrams;
  }

  const durSpan = maxDur - minDur;
  const co2Span = maxCo2 - minCo2;

  let best = routes[0]!;
  let bestScore = Infinity;
  for (const r of routes) {
    const normDur = durSpan > 0 ? (r.durationSeconds - minDur) / durSpan : 0;
    const normCo2 = co2Span > 0 ? (r.co2eGrams - minCo2) / co2Span : 0;
    const score = (1 - p) * normCo2 + p * normDur;
    if (score < bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}
