import { model } from '../config/model.js';
import { clamp, planarM } from '../util/geo.js';

export interface StationReading {
  id: string;
  name: string;
  source: 'openaq' | 'cpcb';
  lat: number;
  lon: number;
  pm25: number;
  pm10?: number;
  no2?: number;
  observedAt: string;
  fetchedAt: number;
}

export interface CamsSample {
  lat: number;
  lon: number;
  pm25: number;
}

export type SourceMode = 'stations' | 'regional' | 'mixed';

/**
 * The background concentration field. One Float32Array of PM2.5 values on a
 * regular grid, plus a matching confidence array, rebuilt whenever the station
 * or CAMS data refreshes.
 */
export class AirGrid {
  readonly lon0: number;
  readonly lat0: number;
  readonly cols: number;
  readonly rows: number;
  readonly cellM: number;
  readonly pm25: Float32Array;
  readonly conf: Float32Array;
  readonly generatedAt: number;
  readonly sourceMode: SourceMode;
  readonly stationCount: number;
  readonly metAt: number | null;

  private constructor(init: {
    lon0: number;
    lat0: number;
    cols: number;
    rows: number;
    cellM: number;
    pm25: Float32Array;
    conf: Float32Array;
    generatedAt: number;
    sourceMode: SourceMode;
    stationCount: number;
    metAt: number | null;
  }) {
    this.lon0 = init.lon0;
    this.lat0 = init.lat0;
    this.cols = init.cols;
    this.rows = init.rows;
    this.cellM = init.cellM;
    this.pm25 = init.pm25;
    this.conf = init.conf;
    this.generatedAt = init.generatedAt;
    this.sourceMode = init.sourceMode;
    this.stationCount = init.stationCount;
    this.metAt = init.metAt;
  }

  static build(
    stations: StationReading[],
    cams: CamsSample[] | null,
    now = Date.now(),
    metAt: number | null = null,
  ): AirGrid {
    if (stations.length === 0 && (!cams || cams.length === 0)) {
      throw new Error('DATA_UNAVAILABLE: no station or regional data to build the field');
    }
    const cellM = model.field.gridM.value;
    const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
    const latSpanM = (maxLat - minLat) * 110_574;
    const lonSpanM = (maxLon - minLon) * 110_574 * Math.cos(((minLat + maxLat) / 2) * (Math.PI / 180));
    const cols = Math.max(2, Math.ceil(lonSpanM / cellM) + 1);
    const rows = Math.max(2, Math.ceil(latSpanM / cellM) + 1);
    const pm25 = new Float32Array(cols * rows);
    const conf = new Float32Array(cols * rows);

    const power = model.field.idwPower.value;
    const radius = model.field.radiusM.value;
    const d0 = model.field.decayD0M.value;
    const cMin = model.field.cMin.value;
    const cMax = model.field.cMax.value;

    const camsValueAt = (lat: number, lon: number): number | null => {
      if (!cams || cams.length === 0) return null;
      let weighted = 0;
      let sumW = 0;
      for (const sample of cams) {
        const d = Math.max(50, planarM(lat, lon, sample.lat, sample.lon));
        const w = 1 / d ** 2;
        weighted += w * sample.pm25;
        sumW += w;
      }
      return sumW > 0 ? weighted / sumW : null;
    };

    const stationMean =
      stations.length > 0
        ? stations.reduce((sum, s) => sum + s.pm25, 0) / stations.length
        : (camsValueAt((minLat + maxLat) / 2, (minLon + maxLon) / 2) ?? cMin);

    let stationWeightedCells = 0;
    for (let row = 0; row < rows; row += 1) {
      const lat = minLat + (row * cellM) / 110_574;
      for (let col = 0; col < cols; col += 1) {
        const lon =
          minLon +
          (col * cellM) / (110_574 * Math.cos(((minLat + maxLat) / 2) * (Math.PI / 180)));
        let weighted = 0;
        let sumW = 0;
        let nearest = Infinity;
        for (const station of stations) {
          const d = planarM(lat, lon, station.lat, station.lon);
          if (d < nearest) nearest = d;
          if (d > radius) continue;
          const w = 1 / Math.max(30, d) ** power;
          weighted += w * station.pm25;
          sumW += w;
        }
        const idw = sumW > 0 ? weighted / sumW : null;
        const ws = Number.isFinite(nearest) ? Math.exp(-nearest / d0) : 0;
        const regional = camsValueAt(lat, lon) ?? stationMean;
        let value: number;
        let confidence: number;
        if (idw === null) {
          value = regional;
          confidence = 0;
        } else {
          value = ws * idw + (1 - ws) * regional;
          confidence = ws;
          stationWeightedCells += 1;
        }
        const index = row * cols + col;
        pm25[index] = clamp(value, cMin, cMax);
        conf[index] = clamp(confidence, 0, 1);
      }
    }

    let sourceMode: SourceMode;
    if (stations.length === 0) sourceMode = 'regional';
    else if (!cams || cams.length === 0) sourceMode = 'stations';
    else sourceMode = stationWeightedCells > 0 ? 'mixed' : 'regional';

    return new AirGrid({
      lon0: minLon,
      lat0: minLat,
      cols,
      rows,
      cellM,
      pm25,
      conf,
      generatedAt: now,
      sourceMode,
      stationCount: stations.length,
      metAt,
    });
  }

  /** Bilinear sample of the field at a coordinate. */
  sample(lat: number, lon: number): { pm25: number; conf: number } {
    const x = ((lon - this.lon0) * 110_574 * Math.cos(((this.lat0 + lat) / 2) * (Math.PI / 180))) / this.cellM;
    const y = ((lat - this.lat0) * 110_574) / this.cellM;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const cx0 = Math.min(this.cols - 1, Math.max(0, x0));
    const cy0 = Math.min(this.rows - 1, Math.max(0, y0));
    const cx1 = Math.min(this.cols - 1, cx0 + 1);
    const cy1 = Math.min(this.rows - 1, cy0 + 1);
    const fx = clamp(x - cx0, 0, 1);
    const fy = clamp(y - cy0, 0, 1);
    const i00 = cy0 * this.cols + cx0;
    const i10 = cy0 * this.cols + cx1;
    const i01 = cy1 * this.cols + cx0;
    const i11 = cy1 * this.cols + cx1;
    const top = this.pm25[i00]! * (1 - fx) + this.pm25[i10]! * fx;
    const bottom = this.pm25[i01]! * (1 - fx) + this.pm25[i11]! * fx;
    const confidenceTop = this.conf[i00]! * (1 - fx) + this.conf[i10]! * fx;
    const confidenceBottom = this.conf[i01]! * (1 - fx) + this.conf[i11]! * fx;
    return {
      pm25: top * (1 - fy) + bottom * fy,
      conf: confidenceTop * (1 - fy) + confidenceBottom * fy,
    };
  }

  toJSON(): {
    bbox: [number, number, number, number];
    width: number;
    height: number;
    cellM: number;
    pm25: number[];
    confidence: number[];
    generatedAt: string;
  } {
    const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
    // Compact payload: rounded to 1 decimal keeps the response small enough for the map.
    return {
      bbox: [minLon, minLat, maxLon, maxLat],
      width: this.cols,
      height: this.rows,
      cellM: this.cellM,
      pm25: Array.from(this.pm25, (v) => Math.round(v * 10) / 10),
      confidence: Array.from(this.conf, (v) => Math.round(v * 100) / 100),
      generatedAt: new Date(this.generatedAt).toISOString(),
    };
  }
}
