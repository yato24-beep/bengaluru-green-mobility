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

export type TransitSearchResult =
  | {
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
      capExceeded: boolean;
    }
  | {
      ok: false;
      error: ApiError;
    };

type PrecomputedModeRate = {
  allowed: boolean;
  gramsPerMeter: number;
  factorId: string;
  factorVersion: string;
};

/**
 * Precomputes grams-per-meter once per mode so the inner search loop
 * avoids allocating string trace arrays on every connection expansion.
 */
function precomputeModeRate(
  mode: 'walk' | 'bus' | 'metro',
  registry: FactorRegistry
): PrecomputedModeRate {
  const sample = calculateLegEmissions(mode, 1000, undefined, undefined, registry);
  if (sample.co2eGrams === null || sample.confidence === 'missing') {
    return {
      allowed: false,
      gramsPerMeter: 0,
      factorId: sample.factorId,
      factorVersion: sample.factorVersion,
    };
  }
  return {
    allowed: true,
    gramsPerMeter: sample.co2eGrams / 1000,
    factorId: sample.factorId,
    factorVersion: sample.factorVersion,
  };
}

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
  registry: FactorRegistry = DEFAULT_FACTOR_REGISTRY,
  maxExpansionsOverride?: number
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
  const maxExpansions = maxExpansionsOverride ?? ROUTING_CAPS.MAX_EXPANSIONS;

  const activeToday = buildActiveServiceSet(bundle.services, timeCtx.dateStr);
  const activeYesterday = buildActiveServiceSet(bundle.services, timeCtx.prevDateStr);

  const departSec = timeCtx.secOfDay;
  const maxArrivalSec = departSec + ROUTING_CAPS.MAX_JOURNEY_SECONDS;
  const windowEndSec = departSec + ROUTING_CAPS.SEARCH_WINDOW_SECONDS;

  // Precompute factor rates once per mode (no trace building in hot loop)
  const excludedMissingFactors: string[] = [];
  const walkRate = precomputeModeRate('walk', registry);
  const busRate = precomputeModeRate('bus', registry);
  const metroRate = precomputeModeRate('metro', registry);

  if (enabledSet.has('bus') && !busRate.allowed) excludedMissingFactors.push(busRate.factorId);
  if (enabledSet.has('metro') && !metroRate.allowed) excludedMissingFactors.push(metroRate.factorId);

  const rateByMode = { bus: busRate, metro: metroRate };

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

  // 1. Direct walk-only option
  if (enabledSet.has('walk') && walkRate.allowed) {
    const directWalk = await directionsProvider.getDirections({
      from: request.origin,
      to: request.destination,
      mode: 'walk',
    });
    if (directWalk && directWalk.distanceMeters <= maxWalkPerLeg) {
      const co2 = Math.round(directWalk.distanceMeters * walkRate.gramsPerMeter * 100) / 100;
      const destLabel: SearchLabel = {
        id: nextLabelId++,
        stopIdx: -2,
        arrivalSec: departSec + directWalk.durationSeconds,
        co2eGrams: co2,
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
          co2eGrams: co2,
          geometry: directWalk.geometry,
          factorId: walkRate.factorId,
          factorVersion: walkRate.factorVersion,
          timeSource: 'routed_estimate',
        },
      };
      destBag.insert(destLabel);
    }
  }

  // 2. Transit access, search, transfers, and egress
  const transitEnabled =
    (enabledSet.has('bus') && busRate.allowed) ||
    (enabledSet.has('metro') && metroRate.allowed);

  let expansions = 0;
  let capExceeded = false;

  if (transitEnabled) {
    const accessStops = await snapStopsWithinWalkLimit(
      request.origin,
      bundle.stops,
      enabledSet,
      maxWalkPerLeg,
      directionsProvider,
      bundle
    );
    const egressStops = await snapStopsWithinWalkLimit(
      request.destination,
      bundle.stops,
      enabledSet,
      maxWalkPerLeg,
      directionsProvider,
      bundle
    );
    const egressByStop = new Map<number, (typeof egressStops)[number]>();
    for (const eg of egressStops) {
      egressByStop.set(eg.stopIdx, eg);
    }

    for (const acc of accessStops) {
      const arr = departSec + acc.walkLeg.durationSeconds;
      if (arr > maxArrivalSec || !walkRate.allowed) continue;
      const co2 = Math.round(acc.walkLeg.distanceMeters * walkRate.gramsPerMeter * 100) / 100;

      const label: SearchLabel = {
        id: nextLabelId++,
        stopIdx: acc.stopIdx,
        arrivalSec: arr,
        co2eGrams: co2,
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
          co2eGrams: co2,
          geometry: acc.walkLeg.geometry,
          factorId: walkRate.factorId,
          factorVersion: walkRate.factorVersion,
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

    while (!heap.isEmpty()) {
      const cur = heap.pop()!;
      expansions++;
      if (expansions > maxExpansions) {
        capExceeded = true;
        break;
      }

      if (cur.stopIdx < 0) continue;

      const lastStepWasWalk = cur.step?.mode === 'walk';

      // No consecutive walking: only allow egress or transfer walks after a transit leg
      if (!lastStepWasWalk) {
        const egress = egressByStop.get(cur.stopIdx);
        if (egress && walkRate.allowed) {
          const destArr = cur.arrivalSec + egress.walkLeg.durationSeconds;
          if (destArr <= maxArrivalSec) {
            const co2 = Math.round(egress.walkLeg.distanceMeters * walkRate.gramsPerMeter * 100) / 100;
            const destLabel: SearchLabel = {
              id: nextLabelId++,
              stopIdx: -2,
              arrivalSec: destArr,
              co2eGrams: cur.co2eGrams + co2,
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
                co2eGrams: co2,
                geometry: egress.walkLeg.geometry,
                factorId: walkRate.factorId,
                factorVersion: walkRate.factorVersion,
                timeSource: 'routed_estimate',
              },
            };
            destBag.insert(destLabel);
          }
        }

        const transfersFromStop = bundle.transfersByStop[cur.stopIdx] ?? [];
        for (const tr of transfersFromStop) {
          if (tr.distanceMeters > maxWalkPerLeg) continue;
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
            activeTripIdx: -1,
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
              factorId: walkRate.factorId,
              factorVersion: walkRate.factorVersion,
              timeSource: 'routed_estimate',
            },
          };
          if (stopBags[tr.toStop]!.insert(nextLabel)) {
            heap.push(nextLabel);
          }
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
        const targetRawDep = cur.arrivalSec - dayOffset;
        let idx = lowerBoundDep(connDepArr, cStart, cEnd, targetRawDep);
        const seenRouteDir = new Set<string>();

        while (idx < cEnd) {
          const absDep = connDepArr[idx]! + dayOffset;
          if (absDep > windowEndSec) break;

          const svcIdx = connSvcArr[idx]!;
          if (activeMask[svcIdx] === 1) {
            const modeStr = MODE_FROM_CODE[connModeArr[idx]! as TransitModeCode];
            const rate = rateByMode[modeStr];
            if (enabledSet.has(modeStr) && rate.allowed) {
              const tIdx = connTripArr[idx]!;
              const sameTrip = cur.activeTripIdx === tIdx;
              const rIdx = connRouteArr[idx]!;
              const destStopIdx = toStop[idx]!;
              const routeDirKey = `${rIdx}:${destStopIdx}`;

              // Skip redundant later departures on the same route+direction unless staying on current trip
              if (sameTrip || !seenRouteDir.has(routeDirKey)) {
                const needsSameStopBuffer =
                  cur.hasUsedTransit && cur.activeTripIdx !== -1 && !sameTrip;
                const effectiveMinDep = needsSameStopBuffer
                  ? cur.arrivalSec + ROUTING_CAPS.DEFAULT_TRANSFER_BUFFER_SECONDS
                  : cur.arrivalSec;

                if (absDep >= effectiveMinDep) {
                  const nextTransfers =
                    cur.hasUsedTransit && !sameTrip ? cur.transfers + 1 : cur.transfers;
                  if (nextTransfers <= maxTransfers) {
                    const absArr = connArrArr[idx]! + dayOffset;
                    if (absArr <= maxArrivalSec) {
                      if (!sameTrip) {
                        seenRouteDir.add(routeDirKey);
                      }

                      const distM = connDistArr[idx]!;
                      const legCo2 = Math.round(distM * rate.gramsPerMeter * 100) / 100;
                      const fromRec = bundle.stops[cur.stopIdx]!;
                      const toRec = bundle.stops[destStopIdx]!;
                      const routeMeta = bundle.routes[rIdx]!;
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
                        co2eGrams: Math.round((cur.co2eGrams + legCo2) * 100) / 100,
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
                          co2eGrams: legCo2,
                          routeId: routeMeta.gtfsRouteId,
                          tripId: tripMeta.gtfsTripId,
                          geometry: geom,
                          factorId: rate.factorId,
                          factorVersion: rate.factorVersion,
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
    capExceeded,
  };
}
