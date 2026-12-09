/**
 * Coarse raster used by the graph builder for landuse (green share, industrial
 * proximity) and for the distance-to-major-road bucket on each edge.
 */
export class Raster {
  readonly cols: number;
  readonly rows: number;
  readonly values: Uint8Array;

  constructor(
    readonly lon0: number,
    readonly lat0: number,
    readonly cellDeg: number,
    readonly widthDeg: number,
    readonly heightDeg: number,
  ) {
    this.cols = Math.ceil(widthDeg / cellDeg) + 1;
    this.rows = Math.ceil(heightDeg / cellDeg) + 1;
    this.values = new Uint8Array(this.cols * this.rows);
  }

  private cell(lon: number, lat: number): number | null {
    const x = Math.floor((lon - this.lon0) / this.cellDeg);
    const y = Math.floor((lat - this.lat0) / this.cellDeg);
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return null;
    return y * this.cols + x;
  }

  mark(lon: number, lat: number, value = 1): void {
    const index = this.cell(lon, lat);
    if (index !== null) this.values[index] = Math.max(this.values[index]!, value);
  }

  at(lon: number, lat: number): number {
    const index = this.cell(lon, lat);
    return index === null ? 0 : this.values[index]!;
  }

  /** Number of marked cells within `radiusDeg` of a coordinate, as a fraction of samples. */
  markFractionNearby(lon: number, lat: number, radiusDeg: number, samples = 12): number {
    let hits = 0;
    let total = 0;
    for (let i = 0; i < samples; i += 1) {
      const angle = (i / samples) * Math.PI * 2;
      const sampleLon = lon + Math.cos(angle) * radiusDeg;
      const sampleLat = lat + Math.sin(angle) * radiusDeg;
      total += 1;
      if (this.at(sampleLon, sampleLat) > 0) hits += 1;
    }
    return total === 0 ? 0 : Math.round((hits / total) * 100);
  }

  /** Approximate distance in metres to the nearest marked cell, capped at maxMetres. */
  distanceM(lon: number, lat: number, maxMetres: number): number {
    const maxCells = Math.ceil(maxMetres / (this.cellDeg * 110_000));
    const cx = Math.floor((lon - this.lon0) / this.cellDeg);
    const cy = Math.floor((lat - this.lat0) / this.cellDeg);
    for (let ring = 0; ring <= maxCells; ring += 1) {
      for (let dy = -ring; dy <= ring; dy += 1) {
        for (let dx = -ring; dx <= ring; dx += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) continue;
          if (this.values[y * this.cols + x]! > 0) {
            return Math.round(ring * this.cellDeg * 110_000);
          }
        }
      }
    }
    return maxMetres;
  }

  /** Fill cells whose centre falls inside a polygon (GeoJSON coordinates). */
  fillPolygon(rings: number[][][]): void {
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (const [lon, lat] of rings[0] ?? []) {
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
    }
    const x0 = Math.max(0, Math.floor((minLon - this.lon0) / this.cellDeg));
    const x1 = Math.min(this.cols - 1, Math.ceil((maxLon - this.lon0) / this.cellDeg));
    const y0 = Math.max(0, Math.floor((minLat - this.lat0) / this.cellDeg));
    const y1 = Math.min(this.rows - 1, Math.ceil((maxLat - this.lat0) / this.cellDeg));
    for (let y = y0; y <= y1; y += 1) {
      const lat = this.lat0 + (y + 0.5) * this.cellDeg;
      for (let x = x0; x <= x1; x += 1) {
        const lon = this.lon0 + (x + 0.5) * this.cellDeg;
        if (pointInPolygon(lon, lat, rings)) this.values[y * this.cols + x] = 1;
      }
    }
  }
}

function pointInPolygon(lon: number, lat: number, rings: number[][][]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const [xi, yi] = ring[i]!;
      const [xj, yj] = ring[j]!;
      const intersects = yi > lat !== yj > lat && lon < ((xj! - xi!) * (lat - yi!)) / (yj! - yi!) + xi!;
      if (intersects) inside = !inside;
    }
  }
  return inside;
}
