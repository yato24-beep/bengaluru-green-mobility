import type { DirectionsLeg, DirectionsProvider, StopRecord, TransitBundle } from '../graph/bundle.types';
import { ROUTING_CAPS } from '../graph/config';
import { haversineMeters } from '../graph/fakeNetwork';
import type { LatLon, TransportMode } from '../graph/tempTypes';

export type SnappedStop = {
  stopIdx: number;
  stop: StopRecord;
  walkLeg: DirectionsLeg;
};

/**
 * Snaps nearby stops per mode within `maxWalkMeters` (capped at 1500m):
 * - Reserves up to 3 nearest metro stations (if 'metro' is enabled)
 * - Selects up to 6 nearby bus stops (if 'bus' is enabled) covering distinct routes
 *   and stop names rather than multiple platforms of a single station.
 */
export async function snapStopsWithinWalkLimit(
  point: LatLon,
  stops: StopRecord[],
  enabledModes: ReadonlySet<TransportMode>,
  maxWalkMeters: number,
  directionsProvider: DirectionsProvider,
  bundle?: TransitBundle,
  maxMetro = 3,
  maxBus = 6
): Promise<SnappedStop[]> {
  const effectiveWalkCap = Math.min(maxWalkMeters, ROUTING_CAPS.MAX_WALK_LEG_METERS);
  if (effectiveWalkCap <= 0) return [];

  const withDist = stops
    .map((s) => ({ stop: s, straight: haversineMeters(point, { lat: s.lat, lon: s.lon }) }))
    .filter((entry) => entry.straight <= effectiveWalkCap)
    .sort((a, b) => a.straight - b.straight);

  const selectedStops = new Map<number, StopRecord>();

  // 1. Reserve nearest metro stations
  if (enabledModes.has('metro')) {
    let metroCount = 0;
    for (const { stop } of withDist) {
      if (stop.modes.includes('metro')) {
        selectedStops.set(stop.id, stop);
        metroCount++;
        if (metroCount >= maxMetro) break;
      }
    }
  }

  // 2. Select nearby bus stops maximizing route coverage & avoiding duplicate platform names
  if (enabledModes.has('bus')) {
    const busCandidates = withDist.filter(({ stop }) => stop.modes.includes('bus'));
    const coveredRoutes = new Set<number>();
    const seenNames = new Set<string>();
    const pickedBus: StopRecord[] = [];

    // First pass: pick stops that add at least one new route and have distinct names
    for (const { stop } of busCandidates) {
      if (pickedBus.length >= maxBus) break;
      const normName = stop.name.trim().toLowerCase();
      if (seenNames.has(normName)) continue;

      if (bundle) {
        const cStart = bundle.connections.stopConnStart[stop.id] ?? 0;
        const cEnd = bundle.connections.stopConnEnd[stop.id] ?? 0;
        let addsNewRoute = false;
        for (let i = cStart; i < cEnd; i++) {
          const rIdx = bundle.connections.routeIdx[i]!;
          if (!coveredRoutes.has(rIdx)) {
            addsNewRoute = true;
            break;
          }
        }
        if (!addsNewRoute && cEnd > cStart) continue;
        for (let i = cStart; i < cEnd; i++) {
          coveredRoutes.add(bundle.connections.routeIdx[i]!);
        }
      }

      seenNames.add(normName);
      pickedBus.push(stop);
    }

    // Second pass: fill remaining bus slots if needed
    if (pickedBus.length < maxBus) {
      for (const { stop } of busCandidates) {
        if (pickedBus.length >= maxBus) break;
        if (!pickedBus.some((b) => b.id === stop.id)) {
          pickedBus.push(stop);
        }
      }
    }

    for (const b of pickedBus) {
      selectedStops.set(b.id, b);
    }
  }

  const snapped: SnappedStop[] = [];
  for (const stop of selectedStops.values()) {
    const leg = await directionsProvider.getDirections({
      from: point,
      to: { lat: stop.lat, lon: stop.lon },
      mode: 'walk',
    });
    if (leg && leg.distanceMeters <= effectiveWalkCap) {
      snapped.push({ stopIdx: stop.id, stop, walkLeg: leg });
    }
  }

  return snapped;
}
