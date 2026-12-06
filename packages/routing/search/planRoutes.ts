import { DEFAULT_FACTOR_REGISTRY, type FactorRegistry } from '../../carbon/factors/factorRegistry';
import type { DirectionsProvider, TransitBundle } from '../graph/bundle.types';
import { ROUTING_CAPS } from '../graph/config';
import { createFakeTransitBundle, createMockDirectionsProvider } from '../graph/fakeNetwork';
import type { ApiError, PlanRequest, PlannedRoute } from '../graph/tempTypes';
import {
  buildRoadCandidates,
  filterParetoCandidates,
  labelAndFormatRoutes,
  type RawRouteCandidate,
} from './candidates';
import { runTransitSearch } from './multiLabelSearch';

export type PlanRoutesDeps = {
  bundle: TransitBundle;
  directionsProvider: DirectionsProvider;
  factorRegistry?: FactorRegistry;
  maxExpansionsOverride?: number;
};

let defaultDepsCache: PlanRoutesDeps | null = null;

function getDefaultDeps(): PlanRoutesDeps {
  if (!defaultDepsCache) {
    defaultDepsCache = {
      bundle: createFakeTransitBundle(),
      directionsProvider: createMockDirectionsProvider(),
      factorRegistry: DEFAULT_FACTOR_REGISTRY,
    };
  }
  return defaultDepsCache;
}

/**
 * Main routing entrypoint. Returns Pareto-sorted PlannedRoute[] or a typed ApiError.
 */
export async function planRoutes(
  request: PlanRequest,
  deps: PlanRoutesDeps = getDefaultDeps()
): Promise<PlannedRoute[] | ApiError> {
  if (request.arriveBy !== undefined && request.arriveBy.trim() !== '') {
    return {
      code: 'ARRIVE_BY_NOT_SUPPORTED',
      message: 'arriveBy is not implemented; please provide departAt.',
      retryable: false,
    };
  }

  if (request.enabledModes.length === 0) {
    return {
      code: 'NO_MODES_ENABLED',
      message: 'At least one transport mode must be enabled.',
      retryable: false,
    };
  }

  const registry = deps.factorRegistry ?? DEFAULT_FACTOR_REGISTRY;

  const transitResult = await runTransitSearch(
    request,
    deps.bundle,
    deps.directionsProvider,
    registry,
    deps.maxExpansionsOverride
  );

  if (!transitResult.ok) {
    return transitResult.error;
  }

  // Check feed calendar range when agencies define feedStart / feedEnd (non-simulated feeds)
  const agencies = deps.bundle.manifest.agencies;
  if (
    agencies.length > 0 &&
    !deps.bundle.manifest.feedVersion.startsWith('simulated') &&
    !deps.bundle.manifest.feedVersion.startsWith('stress')
  ) {
    const minStart = agencies.reduce((a, b) => (a.feedStart < b.feedStart ? a : b)).feedStart;
    const maxEnd = agencies.reduce((a, b) => (a.feedEnd > b.feedEnd ? a : b)).feedEnd;
    if (transitResult.timeCtx.dateStr < minStart || transitResult.timeCtx.dateStr > maxEnd) {
      return {
        code: 'DATE_OUTSIDE_FEED_RANGE',
        message: `departAt date ${transitResult.timeCtx.dateStr} is outside the feed calendar range (${minStart} to ${maxEnd}).`,
        retryable: false,
      };
    }
  }

  const transitCandidates: RawRouteCandidate[] = transitResult.candidates.map((c) => ({
    durationSeconds: c.durationSeconds,
    co2eGrams: c.co2eGrams,
    transfers: c.transfers,
    walkMeters: c.walkMeters,
    distanceMeters: c.steps.reduce((acc, s) => acc + s.distanceMeters, 0),
    hasFrequencyEstimate: c.hasFrequencyEstimate,
    hasRoutedEstimate: c.steps.some((s) => s.timeSource === 'routed_estimate'),
    hasScheduled: c.steps.some(
      (s) => s.timeSource === 'scheduled' || s.timeSource === 'frequency_estimate'
    ),
    steps: c.steps,
  }));

  const roadResult = await buildRoadCandidates(
    request,
    transitResult.departSec,
    deps.directionsProvider,
    registry
  );

  const allMissingFactors = Array.from(
    new Set([...transitResult.excludedMissingFactors, ...roadResult.excludedMissingFactors])
  );

  const combined = filterParetoCandidates([...transitCandidates, ...roadResult.candidates]);

  if (combined.length === 0) {
    if (allMissingFactors.length > 0) {
      return {
        code: 'MISSING_EMISSION_FACTOR',
        message: `No route available; missing emission factor(s): ${allMissingFactors.join(', ')}`,
        retryable: false,
      };
    }
    if (transitResult.capExceeded) {
      return {
        code: 'SEARCH_CAP_EXCEEDED',
        message: `Search aborted after exceeding ${deps.maxExpansionsOverride ?? ROUTING_CAPS.MAX_EXPANSIONS} expansions with no completed routes.`,
        retryable: false,
      };
    }
    return {
      code: 'NO_SCHEDULED_ROUTE',
      message: 'No scheduled route found for the requested origin, destination, and time window.',
      retryable: false,
    };
  }

  return labelAndFormatRoutes(
    combined,
    transitResult.timeCtx,
    transitResult.departSec,
    deps.bundle.manifest.feedVersion,
    allMissingFactors,
    transitResult.capExceeded
  );
}
