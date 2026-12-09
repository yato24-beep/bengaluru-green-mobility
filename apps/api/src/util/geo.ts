export const R_EARTH = 6_371_008.8;

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** Great-circle distance in metres. */
export function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Local planar distance; accurate over city scales and much cheaper than haversine. */
export function planarM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const midLat = toRad((lat1 + lat2) / 2);
  const x = toRad(lon2 - lon1) * Math.cos(midLat) * R_EARTH;
  const y = toRad(lat2 - lat1) * R_EARTH;
  return Math.hypot(x, y);
}

const M_PER_DEG_LAT = 110_574;

/** Distance in metres from a point to a segment, in a local equirectangular frame. */
export function pointToSegmentM(
  pLat: number,
  pLon: number,
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): number {
  const kx = Math.cos(toRad(pLat)) * M_PER_DEG_LAT;
  const ky = M_PER_DEG_LAT;
  const px = (pLon - aLon) * kx;
  const py = (pLat - aLat) * ky;
  const bx = (bLon - aLon) * kx;
  const by = (bLat - aLat) * ky;
  const len2 = bx * bx + by * by;
  let t = len2 === 0 ? 0 : (px * bx + py * by) / len2;
  t = Math.max(0, Math.min(1, t));
  const dx = px - bx * t;
  const dy = py - by * t;
  return Math.hypot(dx, dy);
}

export function bboxOf(points: Array<[number, number]>): [number, number, number, number] {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of points) {
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLon, minLat, maxLon, maxLat];
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function polylineLengthM(coords: Array<[number, number]>): number {
  let total = 0;
  for (let i = 1; i < coords.length; i += 1) {
    total += planarM(
      coords[i - 1]![1],
      coords[i - 1]![0],
      coords[i]![1],
      coords[i]![0],
    );
  }
  return total;
}
