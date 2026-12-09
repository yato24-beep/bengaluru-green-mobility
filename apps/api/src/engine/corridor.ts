import { M_PER_DEG_LAT, model } from '../config/model.js';
import { pointToSegmentM } from '../util/geo.js';
import type { RoadGraph } from './graph.js';

/**
 * Search corridor: an ellipse-ish band around the origin-destination line.
 * Non-corridor edges are excluded from the search, which keeps each Dijkstra
 * inside the city scale instead of scanning the whole graph.
 */
export function buildCorridor(
  graph: RoadGraph,
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  widthM = model.routing.corridorWidthM.value,
): Uint8Array {
  const mask = new Uint8Array(graph.edgeCount);
  const pad = widthM / M_PER_DEG_LAT;
  const minLat = Math.min(fromLat, toLat) - pad;
  const maxLat = Math.max(fromLat, toLat) + pad;
  const minLon = Math.min(fromLon, toLon) - pad;
  const maxLon = Math.max(fromLon, toLon) + pad;

  for (let edge = 0; edge < graph.edgeCount; edge += 1) {
    const a = graph.edgeFrom[edge]!;
    const b = graph.edgeTo[edge]!;
    const lat = (graph.lat[a]! + graph.lat[b]!) / 2 / 1e6;
    const lon = (graph.lon[a]! + graph.lon[b]!) / 2 / 1e6;
    if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) continue;
    const distance = pointToSegmentM(lat, lon, fromLat, fromLon, toLat, toLon);
    if (distance <= widthM) mask[edge] = 1;
  }
  return mask;
}
