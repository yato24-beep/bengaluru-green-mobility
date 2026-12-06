import {
  Query,
  Router,
  RouteTypes,
  type Leg as MinotorLeg,
  type RouteType,
  type Stop,
  type StopsIndex,
  type Timetable,
} from 'minotor';
import { calculateLegEmissions } from '../../carbon/calculate';
import { DEFAULT_FACTOR_REGISTRY, type FactorRegistry } from '../../carbon/factors/factorRegistry';
import type { DirectionsProvider } from '../graph/bundle.types';
import { ROUTING_CAPS } from '../graph/config';
import { haversineMeters } from '../graph/fakeNetwork';
import type { ApiError, LatLon, PlanRequest, PlannedRoute, TransportMode } from '../graph/tempTypes';
import { parseKolkataTime } from './calendarWindow';
import {
  buildRoadCandidates,
  filterParetoCandidates,
  labelAndFormatRoutes,
  type RawRouteCandidate,
} from './candidates';
import type { LabelStep } from './label';

export type MinotorTimetables = {
  weekday: Timetable;
  saturday: Timetable;
  sunday: Timetable;
};

export type MinotorPlanDeps = {
  stopsIndex: StopsIndex;
  timetables: MinotorTimetables | ((key: keyof MinotorTimetables) => Timetable);
  directionsProvider: DirectionsProvider;
  factorRegistry?: FactorRegistry;
  feedVersion?: string;
  feedRange?: { startDate: string; endDate: string };
};

const DEFAULT_FEED_RANGE = {
  startDate: '2026-11-09',
  endDate: '2027-12-04',
};

const routerCache = new WeakMap<Timetable, Router>();
function getOrCreateRouter(timetable: Timetable, stopsIndex: StopsIndex): Router {
  let r = routerCache.get(timetable);
  if (!r) {
    r = new Router(timetable, stopsIndex);
    routerCache.set(timetable, r);
  }
  return r;
}

type SnappedMinotorStop = {
  stop: Stop;
  isMetro: boolean;
  distanceMeters: number;
  durationSeconds: number;
  geometry: LatLon[];
};

function isMetroStop(stop: Stop): boolean {
  return Boolean(stop.sourceStopId?.startsWith('metro:'));
}

function getTimetableKeyForDate(dateStr: string): keyof MinotorTimetables {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return 'weekday';
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (day === 0) return 'sunday';
  if (day === 6) return 'saturday';
  return 'weekday';
}

function minotorRouteTypeToMode(rt: RouteType): 'bus' | 'metro' {
  if (rt === RouteTypes.SUBWAY || rt === RouteTypes.RAIL || rt === RouteTypes.TRAM) {
    return 'metro';
  }
  return 'bus';
}

async function snapMinotorStops(
  point: LatLon,
  stopsIndex: StopsIndex,
  enabledModes: ReadonlySet<TransportMode>,
  maxWalkMeters: number,
  directionsProvider: DirectionsProvider,
  maxMetro = 2,
  maxBus = 3
): Promise<SnappedMinotorStop[]> {
  const effectiveWalkCap = Math.min(maxWalkMeters, ROUTING_CAPS.MAX_WALK_LEG_METERS);
  if (effectiveWalkCap <= 0) return [];

  const nearby = stopsIndex.findStopsByLocation(
    point.lat,
    point.lon,
    80,
    effectiveWalkCap / 1000
  );

  const selected = new Map<number, Stop>();

  if (enabledModes.has('metro')) {
    let metroCount = 0;
    for (const s of nearby) {
      if (isMetroStop(s)) {
        selected.set(s.id, s);
        metroCount++;
        if (metroCount >= maxMetro) break;
      }
    }
  }

  if (enabledModes.has('bus')) {
    const seenNames = new Set<string>();
    let busCount = 0;
    for (const s of nearby) {
      if (isMetroStop(s)) continue;
      const norm = s.name.trim().toLowerCase();
      if (seenNames.has(norm)) continue;
      seenNames.add(norm);
      selected.set(s.id, s);
      busCount++;
      if (busCount >= maxBus) break;
    }
  }

  const results: SnappedMinotorStop[] = [];
  for (const stop of selected.values()) {
    if (stop.lat === undefined || stop.lon === undefined) continue;
    const leg = await directionsProvider.getDirections({
      from: point,
      to: { lat: stop.lat, lon: stop.lon },
      mode: 'walk',
    });
    if (leg && leg.distanceMeters <= effectiveWalkCap) {
      results.push({
        stop,
        isMetro: isMetroStop(stop),
        distanceMeters: leg.distanceMeters,
        durationSeconds: leg.durationSeconds,
        geometry: leg.geometry,
      });
    }
  }
  results.sort((a, b) => a.durationSeconds - b.durationSeconds);
  return results;
}

function isVehicleLeg(leg: MinotorLeg): leg is Extract<MinotorLeg, { route: unknown }> {
  return 'route' in leg && 'departureTime' in leg;
}

/**
 * Computes vehicle leg distance and full stop-sequence geometry along the trip's
 * stops in `Timetable` (instead of straight-line from/to * 1.2).
 */
function computeVehicleLegPath(
  timetable: Timetable,
  stopsIndex: StopsIndex,
  leg: Extract<MinotorLeg, { route: unknown }>,
  fallbackFrom: LatLon,
  fallbackTo: LatLon
): { distanceMeters: number; geometry: LatLon[] } {
  const routes = timetable.routesPassingThrough(leg.from.id);
  for (const r of routes) {
    const info = timetable.getServiceRouteInfo(r);
    if (info.name !== leg.route.name || info.type !== leg.route.type) continue;

    const fromIdx = r.stops.indexOf(leg.from.id);
    if (fromIdx < 0) continue;
    const toIdx = r.stops.indexOf(leg.to.id, fromIdx + 1);
    if (toIdx <= fromIdx) continue;

    const geometry: LatLon[] = [];
    let totalMeters = 0;
    let prevCoord: LatLon | null = null;

    for (let k = fromIdx; k <= toIdx; k++) {
      const st = stopsIndex.findStopById(r.stops[k]!);
      if (st?.lat === undefined || st.lon === undefined) continue;
      const coord: LatLon = { lat: st.lat, lon: st.lon };
      geometry.push(coord);
      if (prevCoord) {
        totalMeters += Math.max(50, Math.round(haversineMeters(prevCoord, coord) * 1.2));
      }
      prevCoord = coord;
    }

    if (geometry.length >= 2 && totalMeters > 0) {
      return { distanceMeters: totalMeters, geometry };
    }
  }

  return {
    distanceMeters: Math.max(100, Math.round(haversineMeters(fallbackFrom, fallbackTo) * 1.2)),
    geometry: [fallbackFrom, fallbackTo],
  };
}

/**
 * Minotor-backed `planRoutes` using merged BMTC + Namma Metro timetables.
 * Queries egress stops individually so later-arriving stops with shorter walks
 * (e.g. Trinity vs MG Road) are never pruned by earlier transit arrivals.
 */
export async function planRoutesMinotor(
  request: PlanRequest,
  deps: MinotorPlanDeps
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

  const timeCtx = parseKolkataTime(request.departAt);
  if (!timeCtx) {
    return {
      code: 'INVALID_DEPART_AT',
      message: 'Invalid departAt timestamp.',
      retryable: false,
    };
  }

  const feedRange = deps.feedRange ?? DEFAULT_FEED_RANGE;
  if (timeCtx.dateStr < feedRange.startDate || timeCtx.dateStr > feedRange.endDate) {
    return {
      code: 'DATE_OUTSIDE_FEED_RANGE',
      message: `departAt date ${timeCtx.dateStr} is outside the feed calendar range (${feedRange.startDate} to ${feedRange.endDate}).`,
      retryable: false,
    };
  }

  const registry = deps.factorRegistry ?? DEFAULT_FACTOR_REGISTRY;
  const enabledSet = new Set<TransportMode>(request.enabledModes);
  const maxWalkPerLeg = Math.min(request.maxWalkMeters, ROUTING_CAPS.MAX_WALK_LEG_METERS);
  const maxTransfers = Math.min(request.maxTransfers, ROUTING_CAPS.MAX_TRANSFERS);
  const departSec = timeCtx.secOfDay;

  const excludedMissingFactors: string[] = [];
  const walkFactor = calculateLegEmissions('walk', 1000, undefined, undefined, registry);
  const busFactor = calculateLegEmissions('bus', 1000, undefined, undefined, registry);
  const metroFactor = calculateLegEmissions('metro', 1000, undefined, undefined, registry);

  const busAllowed = enabledSet.has('bus') && busFactor.co2eGrams !== null && busFactor.confidence !== 'missing';
  const metroAllowed = enabledSet.has('metro') && metroFactor.co2eGrams !== null && metroFactor.confidence !== 'missing';

  if (enabledSet.has('bus') && !busAllowed) excludedMissingFactors.push(busFactor.factorId);
  if (enabledSet.has('metro') && !metroAllowed) excludedMissingFactors.push(metroFactor.factorId);

  const rawCandidates: RawRouteCandidate[] = [];

  // 1. Direct walk-only candidate
  if (enabledSet.has('walk') && walkFactor.co2eGrams !== null) {
    const directWalk = await deps.directionsProvider.getDirections({
      from: request.origin,
      to: request.destination,
      mode: 'walk',
    });
    if (directWalk && directWalk.distanceMeters <= maxWalkPerLeg) {
      const co2 = calculateLegEmissions('walk', directWalk.distanceMeters, undefined, undefined, registry).co2eGrams ?? 0;
      rawCandidates.push({
        durationSeconds: directWalk.durationSeconds,
        co2eGrams: co2,
        transfers: 0,
        walkMeters: directWalk.distanceMeters,
        distanceMeters: directWalk.distanceMeters,
        hasFrequencyEstimate: false,
        hasRoutedEstimate: true,
        hasScheduled: false,
        steps: [
          {
            mode: 'walk',
            from: request.origin,
            to: request.destination,
            fromName: request.origin.label,
            toName: request.destination.label,
            depSec: departSec,
            arrSec: departSec + directWalk.durationSeconds,
            distanceMeters: directWalk.distanceMeters,
            co2eGrams: co2,
            geometry: directWalk.geometry,
            factorId: walkFactor.factorId,
            factorVersion: walkFactor.factorVersion,
            timeSource: 'routed_estimate',
          },
        ],
      });
    }
  }

  // 2. Minotor transit search (querying each egress stop individually)
  if (busAllowed || metroAllowed) {
    const activeTransitModes = new Set<TransportMode>([
      ...(busAllowed ? ['bus' as const] : []),
      ...(metroAllowed ? ['metro' as const] : []),
    ]);

    const accessStops = await snapMinotorStops(
      request.origin,
      deps.stopsIndex,
      activeTransitModes,
      maxWalkPerLeg,
      deps.directionsProvider
    );
    const egressStops = await snapMinotorStops(
      request.destination,
      deps.stopsIndex,
      activeTransitModes,
      maxWalkPerLeg,
      deps.directionsProvider
    );

    if (accessStops.length > 0 && egressStops.length > 0) {
      const resolveTimetable = (key: keyof MinotorTimetables): Timetable =>
        typeof deps.timetables === 'function' ? deps.timetables(key) : deps.timetables[key];

      const ttRuns: Array<{ timetable: Timetable; baseMin: number; dayOffsetSec: number }> = [
        {
          timetable: resolveTimetable(getTimetableKeyForDate(timeCtx.dateStr)),
          baseMin: Math.floor(departSec / 60),
          dayOffsetSec: 0,
        },
      ];
      if (departSec < 3 * 3600) {
        ttRuns.push({
          timetable: resolveTimetable(getTimetableKeyForDate(timeCtx.prevDateStr)),
          baseMin: Math.floor(departSec / 60) + 1440,
          dayOffsetSec: -86400,
        });
      }

      const metroSet = new Set<RouteType>([RouteTypes.SUBWAY, RouteTypes.RAIL, RouteTypes.TRAM]);
      const busSet = new Set<RouteType>([RouteTypes.BUS]);
      const allRt = new Set<RouteType>([
        ...(busAllowed ? busSet : []),
        ...(metroAllowed ? metroSet : []),
      ]);

      const modeSets: Array<{ rtSet: Set<RouteType>; label: 'all' | 'metro' | 'bus' }> = [
        { rtSet: allRt, label: 'all' },
      ];
      if (busAllowed && metroAllowed) {
        modeSets.push({ rtSet: metroSet, label: 'metro' });
        modeSets.push({ rtSet: busSet, label: 'bus' });
      }

      for (const { timetable, baseMin, dayOffsetSec } of ttRuns) {
        const router = getOrCreateRouter(timetable, deps.stopsIndex);

        for (let accIdx = 0; accIdx < accessStops.length; accIdx++) {
          const acc = accessStops[accIdx]!;
          const accessWalkMin = Math.ceil(acc.durationSeconds / 60);
          const depOffsetsMin = [0];

          for (const { rtSet, label: modeLabel } of modeSets) {
            if (modeLabel === 'metro' && !acc.isMetro) continue;
            if (modeLabel === 'bus' && acc.isMetro) continue;

            for (const eg of egressStops) {
              if (modeLabel === 'metro' && !eg.isMetro) continue;
              if (modeLabel === 'bus' && eg.isMetro) continue;

              const singleTarget = new Set<number>([eg.stop.id]);

              for (const offsetMin of depOffsetsMin) {
                const queryDepMin = baseMin + accessWalkMin + offsetMin;
                const query = new Query.Builder()
                  .from(acc.stop.id)
                  .to(singleTarget)
                  .departureTime(queryDepMin)
                  .maxTransfers(maxTransfers)
                  .minTransferTime(3)
                  .maxDuration(ROUTING_CAPS.MAX_JOURNEY_SECONDS / 60)
                  .transportModes(rtSet)
                  .build();

                const result = router.route(query);
                const transferCaps = maxTransfers > 0 ? [maxTransfers, 0] : [0];

                for (const xferLimit of transferCaps) {
                  const mRoute = result.bestRoute(singleTarget, xferLimit);
                  if (!mRoute || mRoute.legs.length === 0) continue;

                  const legs = [...mRoute.legs];
                  if (!isVehicleLeg(legs[0]!)) continue;
                  if (!isVehicleLeg(legs[legs.length - 1]!)) continue;

                  const steps: LabelStep[] = [];
                  let totalCo2 = 0;
                  let totalDist = 0;
                  let totalWalk = acc.distanceMeters + eg.distanceMeters;
                  let vehicleLegsCount = 0;
                  let validCarbon = true;

                  // Access walk
                  steps.push({
                    mode: 'walk',
                    from: request.origin,
                    to: { lat: acc.stop.lat!, lon: acc.stop.lon! },
                    fromName: request.origin.label,
                    toName: acc.stop.name,
                    depSec: departSec,
                    arrSec: departSec + acc.durationSeconds,
                    distanceMeters: acc.distanceMeters,
                    co2eGrams: 0,
                    geometry: acc.geometry,
                    factorId: walkFactor.factorId,
                    factorVersion: walkFactor.factorVersion,
                    timeSource: 'routed_estimate',
                  });
                  totalDist += acc.distanceMeters;

                  for (const leg of legs) {
                    const fromLatLon: LatLon = {
                      lat: leg.from.lat ?? request.origin.lat,
                      lon: leg.from.lon ?? request.origin.lon,
                    };
                    const toLatLon: LatLon = {
                      lat: leg.to.lat ?? request.destination.lat,
                      lon: leg.to.lon ?? request.destination.lon,
                    };

                    if (isVehicleLeg(leg)) {
                      vehicleLegsCount++;
                      const mode = minotorRouteTypeToMode(leg.route.type);
                      const { distanceMeters: distM, geometry } = computeVehicleLegPath(
                        timetable,
                        deps.stopsIndex,
                        leg,
                        fromLatLon,
                        toLatLon
                      );
                      const carbon = calculateLegEmissions(mode, distM, undefined, undefined, registry);
                      if (carbon.co2eGrams === null || carbon.confidence === 'missing') {
                        validCarbon = false;
                        break;
                      }
                      const depS = leg.departureTime * 60 + dayOffsetSec;
                      const arrS = leg.arrivalTime * 60 + dayOffsetSec;
                      steps.push({
                        mode,
                        from: fromLatLon,
                        to: toLatLon,
                        fromName: leg.from.name,
                        toName: leg.to.name,
                        depSec: depS,
                        arrSec: arrS,
                        distanceMeters: distM,
                        co2eGrams: carbon.co2eGrams,
                        routeId: leg.route.name,
                        tripId: `${leg.route.name}:${leg.departureTime}`,
                        geometry,
                        factorId: carbon.factorId,
                        factorVersion: carbon.factorVersion,
                        timeSource: 'scheduled',
                      });
                      totalCo2 += carbon.co2eGrams;
                      totalDist += distM;
                    } else {
                      const distM = Math.round(haversineMeters(fromLatLon, toLatLon) * 1.2);
                      if (distM > maxWalkPerLeg) {
                        validCarbon = false;
                        break;
                      }
                      const durS = 'duration' in leg ? leg.duration * 60 : (leg.minTransferTime ?? 3) * 60;
                      const prevArr = steps[steps.length - 1]!.arrSec;
                      steps.push({
                        mode: 'walk',
                        from: fromLatLon,
                        to: toLatLon,
                        fromName: leg.from.name,
                        toName: leg.to.name,
                        depSec: prevArr,
                        arrSec: prevArr + durS,
                        distanceMeters: distM,
                        co2eGrams: 0,
                        geometry: [fromLatLon, toLatLon],
                        factorId: walkFactor.factorId,
                        factorVersion: walkFactor.factorVersion,
                        timeSource: 'routed_estimate',
                      });
                      totalWalk += distM;
                      totalDist += distM;
                    }
                  }

                  if (!validCarbon || vehicleLegsCount === 0) continue;

                  // Egress walk + final arrival INCLUDING egress walk
                  const lastTransitArr = steps[steps.length - 1]!.arrSec;
                  const finalArrSec = lastTransitArr + eg.durationSeconds;
                  const totalDuration = finalArrSec - departSec;
                  if (totalDuration < 0 || totalDuration > ROUTING_CAPS.MAX_JOURNEY_SECONDS) continue;

                  steps.push({
                    mode: 'walk',
                    from: { lat: eg.stop.lat!, lon: eg.stop.lon! },
                    to: request.destination,
                    fromName: eg.stop.name,
                    toName: request.destination.label,
                    depSec: lastTransitArr,
                    arrSec: finalArrSec,
                    distanceMeters: eg.distanceMeters,
                    co2eGrams: 0,
                    geometry: eg.geometry,
                    factorId: walkFactor.factorId,
                    factorVersion: walkFactor.factorVersion,
                    timeSource: 'routed_estimate',
                  });
                  totalDist += eg.distanceMeters;

                  rawCandidates.push({
                    durationSeconds: totalDuration,
                    co2eGrams: Math.round(totalCo2 * 100) / 100,
                    transfers: Math.max(0, vehicleLegsCount - 1),
                    walkMeters: totalWalk,
                    distanceMeters: totalDist,
                    hasFrequencyEstimate: false,
                    hasRoutedEstimate: true,
                    hasScheduled: true,
                    steps,
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  // 3. Road / cycle candidates
  const roadResult = await buildRoadCandidates(
    request,
    departSec,
    deps.directionsProvider,
    registry
  );

  const allMissingFactors = Array.from(
    new Set([...excludedMissingFactors, ...roadResult.excludedMissingFactors])
  );

  const combined = filterParetoCandidates([...rawCandidates, ...roadResult.candidates]);
  if (combined.length === 0) {
    if (allMissingFactors.length > 0) {
      return {
        code: 'MISSING_EMISSION_FACTOR',
        message: `No route available; missing emission factor(s): ${allMissingFactors.join(', ')}`,
        retryable: false,
      };
    }
    return {
      code: 'NO_SCHEDULED_ROUTE',
      message: 'No scheduled route found for the requested origin, destination, and time window.',
      retryable: false,
    };
  }

  const routes = labelAndFormatRoutes(
    combined,
    timeCtx,
    departSec,
    deps.feedVersion ?? 'minotor-bmtc-metro-v1',
    allMissingFactors
  );

  for (const r of routes) {
    r.assumptions.push(
      'Schedule uses representative weekday/Saturday/Sunday minotor timetable; date-specific holiday exceptions require per-date timetable build.'
    );
  }

  return routes;
}
