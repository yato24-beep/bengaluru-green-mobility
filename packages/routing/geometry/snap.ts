import type { DirectionsLeg, DirectionsProvider, StopRecord } from '../graph/bundle.types';
import { ROUTING_CAPS } from '../graph/config';
import { haversineMeters } from '../graph/fakeNetwork';
import type { LatLon, TransportMode } from '../graph/tempTypes';

export type SnappedStop = {
  stopIdx: number;
  stop: StopRecord;
  walkLeg: DirectionsLeg;
};

/**
 * Finds candidate access/egress stops within `maxWalkMeters` (capped at 1500m),
 * using Haversine pre-filtering and the injected DirectionsProvider for walk geometry.
 */
export async function snapStopsWithinWalkLimit(
  point: LatLon,
  stops: StopRecord[],
  enabledModes: ReadonlySet<TransportMode>,
  maxWalkMeters: number,
  directionsProvider: DirectionsProvider,
  maxCandidates = 6
): Promise<SnappedStop[]> {
  const effectiveWalkCap = Math.min(maxWalkMeters, ROUTING_CAPS.MAX_WALK_LEG_METERS);
  if (effectiveWalkCap <= 0) return [];

  // Pre-filter by straight-line distance (straight <= routed)
  const nearby = stops
    .filter((s) => s.modes.some((m) => enabledModes.has(m)))
    .map((s) => ({ stop: s, straight: haversineMeters(point, { lat: s.lat, lon: s.lon }) }))
    .filter((entry) => entry.straight <= effectiveWalkCap)
    .sort((a, b) => a.straight - b.straight)
    .slice(0, maxCandidates);

  const snapped: SnappedStop[] = [];
  for (const { stop } of nearby) {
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
