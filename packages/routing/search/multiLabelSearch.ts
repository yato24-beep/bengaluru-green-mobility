import { calculateLegEmissions } from '../../carbon/calculate';
import { DEFAULT_FACTOR_REGISTRY, type FactorRegistry } from '../../carbon/factors/factorRegistry';
import {
  MODE_FROM_CODE,
  type DirectionsProvider,
  type TransitBundle,
  type TransitModeCode,
} from '../graph/bundle.types';
import { ROUTING_CAPS } from '../graph/config';
import type { ApiError, LatLon, PlanRequest, TransportMode } from '../graph/tempTypes';
import { snapStopsWithinWalkLimit } from '../geometry/snap';
import { BinaryHeap } from './binaryHeap';
import { buildActiveServiceSet, parseKolkataTime, type KolkataTimeContext } from './calendarWindow';
import { LabelBag } from './dominance';
import { reconstructSteps, type LabelStep, type SearchLabel } from './label';

export type TransitSearchResult = {
  ok: true;
  timeCtx: KolkataTimeContext;
  departSec: number;
  candidates: Array<{
    arrivalSec: number;
    durationSeconds: number;
    co2eGrams: number;
    transfers: number;
    walkMeters: number;
    hasFrequencyEstimate: boolean;
    steps: LabelStep[];
  }>;
  excludedMissingFactors: string[];
  expansions: number;
} | {
  ok: false;
  error: ApiError;
};

/**
 * Binary search for the first connection index in `[start, end)` with `depSec >= targetDep`.
 */
export function lowerBoundDep(
  depSec: Int32Array,
  start: number,
  end: number,
  targetDep: number
): number {
  let lo = start;
  let hi = end;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (depSec[mid]! < targetDep) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export async function runTransitSearch(
  request: PlanRequest,
  bundle: TransitBundle,
  directionsProvider: DirectionsProvider,
  registry: FactorRegistry = DEFAULT_FACTOR_REGISTRY
): Promise<TransitSearchResult> {
  const timeCtx = parseKolkataTime(request.departAt);
  if (!timeCtx) {
    return {
      ok: false,
      error: { code: 'INVALID_DEPART_AT', message: 'Invalid departAt timestamp.', retryable: false },
    };
  }

  const enabledSet = new Set<TransportMode>(request.enabledModes);
  const maxWalkPerLeg = Math.min(request.maxWalkMeters, ROUTING_CAPS.MAX_WALK_LEG_METERS);
  const maxTransfers = Math.min(request.maxTransfers, ROUTING_CAPS.MAX_TRANSFERS);

  // Active service masks for today (dayOffset = 0) and yesterday (dayOffset = -86400 for >24:00 trips)
  const activeToday = buildActiveServiceSet(bundle.services, timeCtx.dateStr);
  const activeYesterday = buildActiveServiceSet(bundle.services, timeCtx.prevDateStr);

  const departSec = timeCtx.secOfDay;
  const maxArrivalSec = departSec + ROUTING_CAPS.MAX_JOURNEY_SECONDS;
  const windowEndSec = departSec + ROUTING_CAPS.SEARCH_WINDOW_SECONDS;

  // Pre-compute carbon factor check for bus and metro
  const excludedMissingFactors: string[] = [];
  const modeAllowedByCarbon: Record<'bus' | 'metro', boolean> = { bus: true, metro: true };
  for (const m of ['bus', 'metro'] as const) {
    if (enabledSet.has(m)) {
      const check = calculateLegEmissions(m, 1000, undefined, undefined, registry);
      if (check.co2eGrams === null || check.confidence === 'missing') {
        modeAllowedByCarbon[m] = false;
        excludedMissingFactors.push(check.factorId);
      }
    }
  }

  const stopCount = bundle.stops.length;
  const stopBags: LabelBag[] = Array.from(
    { length: stopCount },
    () => new LabelBag(ROUTING_CAPS.MAX_LABELS_PER_STOP)
  );
  const destBag = new LabelBag(ROUTING_CAPS.MAX_LABELS_PER_STOP * 2);

  const heap = new BinaryHeap<SearchLabel>((a, b) => {
    const t = a.arrivalSec - b.arrivalSec;
    return t !== 0 ? t : a.co2eGrams - b.co2eGrams;
  });

  let nextLabelId = 1;

  // 1. Direct walk-only option (or same origin/destination)
  if (enabledSet.has('walk')) {
    const directWalk = await directionsProvider.getDirections({
      from: request.origin,
      to: request.destination,
      mode: 'walk',
    });
    if (directWalk && directWalk.distanceMeters <= maxWalkPerLeg) {
      const walkCarbon = calculateLegEmissions('walk', directWalk.distanceMeters, undefined, undefined, registry);
      if (walkCarbon.co2eGrams !== null) {
        const destLabel: SearchLabel = {
          id: nextLabelId++,
          stopIdx: -2,
          arrivalSec: departSec + directWalk.durationSeconds,
          co2eGrams: walkCarbon.co2eGrams,
          transfers: 0,
          walkMeters: directWalk.distanceMeters,
          activeTripIdx: -1,
          hasUsedTransit: false,
          hasFrequencyEstimate: false,
          parent: null,
          step: {
            mode: 'walk',
            from: request.origin,
            to: request.destination,
            fromName: request.origin.label,
            toName: request.destination.label,
            depSec: departSec,
            arrSec: departSec + directWalk.durationSeconds,
            distanceMeters: directWalk.distanceMeters,
            co2eGrams: walkCarbon.co2eGrams,
            geometry: directWalk.geometry,
            factorId: walkCarbon.factorId,
            factorVersion: walkCarbon.factorVersion,
            timeSource: 'routed_estimate',
          },
        };
        destBag.insert(destLabel);
      }
    }
  }

  // 2. Access & egress snapping (only if bus or metro is enabled and has valid carbon factor)
  const transitEnabled =
    (enabledSet.has('bus') && modeAllowedByCarbon.bus) ||
    (enabledSet.has('metro') && modeAllowedByCarbon.metro);

  if (transitEnabled) {
    const accessStops = await snapStopsWithinWalkLimit(
      request.origin,
      bundle.stops,
      enabledSet,
      maxWalkPerLeg,
      directionsProvider
    );
    const egressStops = await snapStopsWithinWalkLimit(
      request.destination,
      bundle.stops,
      enabledSet,
      maxWalkPerLeg,
      directionsProvider
    );
    const egressByStop = new Map<number, (typeof egressStops)[number]>();
    for (const eg of egressStops) {
      egressByStop.set(eg.stopIdx, eg);
    }

    for (const acc of accessStops) {
      const arr = departSec + acc.walkLeg.durationSeconds;
      if (arr > maxArrivalSec) continue;
      const walkCarbon = calculateLegEmissions('walk', acc.walkLeg.distanceMeters, undefined, undefined, registry);
      if (walkCarbon.co2eGrams === null) continue;

      const label: SearchLabel = {
        id: nextLabelId++,
        stopIdx: acc.stopIdx,
        arrivalSec: arr,
        co2eGrams: walkCarbon.co2eGrams,
        transfers: 0,
        walkMeters: acc.walkLeg.distanceMeters,
        activeTripIdx: -1,
        hasUsedTransit: false,
        hasFrequencyEstimate: false,
        parent: null,
        step: {
          mode: 'walk',
          from: request.origin,
          to: { lat: acc.stop.lat, lon: acc.stop.lon },
          fromName: request.origin.label,
          toName: acc.stop.name,
          depSec: departSec,
          arrSec: arr,
          distanceMeters: acc.walkLeg.distanceMeters,
          co2eGrams: walkCarbon.co2eGrams,
          geometry: acc.walkLeg.geometry,
          factorId: walkCarbon.factorId,
          factorVersion: walkCarbon.factorVersion,
          timeSource: 'routed_estimate',
        },
      };
      if (stopBags[acc.stopIdx]!.insert(label)) {
        heap.push(label);
      }
    }

    const {
      stopConnStart,
      stopConnEnd,
      toStop,
      depSec: connDepArr,
      arrSec: connArrArr,
      tripIdx: connTripArr,
      routeIdx: connRouteArr,
      serviceIdx: connSvcArr,
      mode: connModeArr,
      distanceMeters: connDistArr,
      isFrequencyEstimate: connFreqArr,
    } = bundle.connections;

    let expansions = 0;

    while (!heap.isEmpty()) {
      const cur = heap.pop()!;
      expansions++;
      if (expansions > ROUTING_CAPS.MAX_EXPANSIONS) {
        return {
          ok: false,
          error: {
            code: 'SEARCH_CAP_EXCEEDED',
            message: `Search aborted after exceeding ${ROUTING_CAPS.MAX_EXPANSIONS} expansions.`,
            retryable: false,
          },
        };
      }

      if (cur.stopIdx < 0) continue;

      // Check egress to destination from cur.stopIdx
      const egress = egressByStop.get(cur.stopIdx);
      if (egress) {
        const destArr = cur.arrivalSec + egress.walkLeg.durationSeconds;
        if (destArr <= maxArrivalSec) {
          const walkCarbon = calculateLegEmissions('walk', egress.walkLeg.distanceMeters, undefined, undefined, registry);
          if (walkCarbon.co2eGrams !== null) {
            const destLabel: SearchLabel = {
              id: nextLabelId++,
              stopIdx: -2,
              arrivalSec: destArr,
              co2eGrams: cur.co2eGrams + walkCarbon.co2eGrams,
              transfers: cur.transfers,
              walkMeters: cur.walkMeters + egress.walkLeg.distanceMeters,
              activeTripIdx: -1,
              hasUsedTransit: cur.hasUsedTransit,
              hasFrequencyEstimate: cur.hasFrequencyEstimate,
              parent: cur,
              step: {
                mode: 'walk',
                from: { lat: egress.stop.lat, lon: egress.stop.lon },
                to: request.destination,
                fromName: egress.stop.name,
                toName: request.destination.label,
                depSec: cur.arrivalSec,
                arrSec: destArr,
                distanceMeters: egress.walkLeg.distanceMeters,
                co2eGrams: walkCarbon.co2eGrams,
                geometry: egress.walkLeg.geometry,
                factorId: walkCarbon.factorId,
                factorVersion: walkCarbon.factorVersion,
                timeSource: 'routed_estimate',
              },
            };
            destBag.insert(destLabel);
          }
        }
      }

      // Expand walk transfers from cur.stopIdx (only if we are not exceeding transfer cap)
      const transfersFromStop = bundle.transfersByStop[cur.stopIdx] ?? [];
      for (const tr of transfersFromStop) {
        if (tr.distanceMeters > maxWalkPerLeg) continue;
        // Transferring from a transit trip to another stop counts as a transfer on next board,
        // and we apply walkSeconds + bufferSeconds here.
        const trArr = cur.arrivalSec + tr.walkSeconds + tr.bufferSeconds;
        if (trArr > maxArrivalSec) continue;
        const fromStopRec = bundle.stops[tr.fromStop]!;
        const toStopRec = bundle.stops[tr.toStop]!;
        const nextLabel: SearchLabel = {
          id: nextLabelId++,
          stopIdx: tr.toStop,
          arrivalSec: trArr,
          co2eGrams: cur.co2eGrams,
          transfers: cur.transfers,
          walkMeters: cur.walkMeters + tr.distanceMeters,
          activeTripIdx: -1, // buffered at target stop
          hasUsedTransit: cur.hasUsedTransit,
          hasFrequencyEstimate: cur.hasFrequencyEstimate,
          parent: cur,
          step: {
            mode: 'walk',
            from: { lat: fromStopRec.lat, lon: fromStopRec.lon },
            to: { lat: toStopRec.lat, lon: toStopRec.lon },
            fromName: fromStopRec.name,
            toName: toStopRec.name,
            depSec: cur.arrivalSec,
            arrSec: trArr,
            distanceMeters: tr.distanceMeters,
            co2eGrams: 0,
            geometry: [
              { lat: fromStopRec.lat, lon: fromStopRec.lon },
              { lat: toStopRec.lat, lon: toStopRec.lon },
            ],
            timeSource: 'routed_estimate',
          },
        };
        if (stopBags[tr.toStop]!.insert(nextLabel)) {
          heap.push(nextLabel);
        }
      }

      // Expand transit connections for both today (offset 0) and yesterday (offset -86400)
      const cStart = stopConnStart[cur.stopIdx]!;
      const cEnd = stopConnEnd[cur.stopIdx]!;
      if (cStart >= cEnd) continue;

      for (const [dayOffset, activeMask] of [
        [0, activeToday],
        [-86400, activeYesterday],
      ] as const) {
        const minBoardAbs = cur.arrivalSec;
        const targetRawDep = minBoardAbs - dayOffset;
        let idx = lowerBoundDep(connDepArr, cStart, cEnd, targetRawDep);

        while (idx < cEnd) {
          const absDep = connDepArr[idx]! + dayOffset;
          if (absDep > windowEndSec) break;

          const svcIdx = connSvcArr[idx]!;
          if (activeMask[svcIdx] === 1) {
            const modeStr = MODE_FROM_CODE[connModeArr[idx]! as TransitModeCode];
            if (enabledSet.has(modeStr) && modeAllowedByCarbon[modeStr]) {
              const tIdx = connTripArr[idx]!;
              const sameTrip = cur.activeTripIdx === tIdx;
              // Apply transfer buffer if changing from a previous transit trip at the same stop
              const needsSameStopBuffer = cur.hasUsedTransit && cur.activeTripIdx !== -1 && !sameTrip;
              const effectiveMinDep = needsSameStopBuffer
                ? cur.arrivalSec + ROUTING_CAPS.DEFAULT_TRANSFER_BUFFER_SECONDS
                : cur.arrivalSec;

              if (absDep >= effectiveMinDep) {
                const nextTransfers =
                  cur.hasUsedTransit && !sameTrip ? cur.transfers + 1 : cur.transfers;
                if (nextTransfers <= maxTransfers) {
                  const absArr = connArrArr[idx]! + dayOffset;
                  if (absArr <= maxArrivalSec) {
                    const distM = connDistArr[idx]!;
                    const carbon = calculateLegEmissions(modeStr, distM, undefined, undefined, registry);
                    if (carbon.co2eGrams !== null) {
                      const destStopIdx = toStop[idx]!;
                      const fromRec = bundle.stops[cur.stopIdx]!;
                      const toRec = bundle.stops[destStopIdx]!;
                      const routeMeta = bundle.routes[connRouteArr[idx]!]!;
                      const tripMeta = bundle.trips[tIdx]!;
                      const isFreq = connFreqArr[idx]! === 1;
                      const geom: LatLon[] = [
                        { lat: fromRec.lat, lon: fromRec.lon },
                        { lat: toRec.lat, lon: toRec.lon },
                      ];

                      const nextLabel: SearchLabel = {
                        id: nextLabelId++,
                        stopIdx: destStopIdx,
                        arrivalSec: absArr,
                        co2eGrams: Math.round((cur.co2eGrams + carbon.co2eGrams) * 100) / 100,
                        transfers: nextTransfers,
                        walkMeters: cur.walkMeters,
                        activeTripIdx: tIdx,
                        hasUsedTransit: true,
                        hasFrequencyEstimate: cur.hasFrequencyEstimate || isFreq,
                        parent: cur,
                        step: {
                          mode: modeStr,
                          from: { lat: fromRec.lat, lon: fromRec.lon },
                          to: { lat: toRec.lat, lon: toRec.lon },
                          fromName: fromRec.name,
                          toName: toRec.name,
                          depSec: absDep,
                          arrSec: absArr,
                          distanceMeters: distM,
                          co2eGrams: carbon.co2eGrams,
                          routeId: routeMeta.gtfsRouteId,
                          tripId: tripMeta.gtfsTripId,
                          geometry: geom,
                          factorId: carbon.factorId,
                          factorVersion: carbon.factorVersion,
                          timeSource: isFreq ? 'frequency_estimate' : 'scheduled',
                        },
                      };
                      if (stopBags[destStopIdx]!.insert(nextLabel)) {
                        heap.push(nextLabel);
                      }
                    }
                  }
                }
              }
            }
          }
          idx++;
        }
      }
    }

    const candidates = destBag.getAll().map((l) => ({
      arrivalSec: l.arrivalSec,
      durationSeconds: l.arrivalSec - departSec,
      co2eGrams: l.co2eGrams,
      transfers: l.transfers,
      walkMeters: l.walkMeters,
      hasFrequencyEstimate: l.hasFrequencyEstimate,
      steps: reconstructSteps(l),
    }));

    return {
      ok: true,
      timeCtx,
      departSec,
      candidates,
      excludedMissingFactors,
      expansions,
    };
  }

  const candidates = destBag.getAll().map((l) => ({
    arrivalSec: l.arrivalSec,
    durationSeconds: l.arrivalSec - departSec,
    co2eGrams: l.co2eGrams,
    transfers: l.transfers,
    walkMeters: l.walkMeters,
    hasFrequencyEstimate: l.hasFrequencyEstimate,
    steps: reconstructSteps(l),
  }));

  return {
    ok: true,
    timeCtx,
    departSec,
    candidates,
    excludedMissingFactors,
    expansions: 0,
  };
}
