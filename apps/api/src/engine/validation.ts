import { model } from '../config/model.js';
import { planarM } from '../util/geo.js';
import type { StationReading } from './grid.js';

export interface ValidationResult {
  nStations: number;
  mae: number;
  rmse: number;
  bias: number;
  perStation: Array<{ id: string; name: string; observed: number; predicted: number; error: number }>;
}

/**
 * Leave-one-station-out validation of the interpolation: for every station,
 * predict its reading from the others with the same IDW settings the field uses,
 * then report MAE / RMSE / bias. With few stations the error is large; showing it
 * is the point.
 */
export function leaveOneOut(stations: StationReading[]): ValidationResult {
  const usable = stations.filter((station) => Number.isFinite(station.pm25) && station.pm25 > 0);
  if (usable.length < 3) {
    return { nStations: usable.length, mae: 0, rmse: 0, bias: 0, perStation: [] };
  }
  const power = model.field.idwPower.value;
  const radius = model.field.radiusM.value;
  const perStation: ValidationResult['perStation'] = [];

  for (const target of usable) {
    let weighted = 0;
    let sumW = 0;
    for (const other of usable) {
      if (other.id === target.id) continue;
      const distance = planarM(target.lat, target.lon, other.lat, other.lon);
      if (distance > radius) continue;
      const weight = 1 / Math.max(30, distance) ** power;
      weighted += weight * other.pm25;
      sumW += weight;
    }
    if (sumW === 0) continue;
    const predicted = weighted / sumW;
    perStation.push({
      id: target.id,
      name: target.name,
      observed: target.pm25,
      predicted: Math.round(predicted * 10) / 10,
      error: Math.round((predicted - target.pm25) * 10) / 10,
    });
  }

  if (perStation.length === 0) {
    return { nStations: usable.length, mae: 0, rmse: 0, bias: 0, perStation: [] };
  }

  const errors = perStation.map((entry) => entry.predicted - entry.observed);
  const mae = errors.reduce((sum, error) => sum + Math.abs(error), 0) / errors.length;
  const rmse = Math.sqrt(errors.reduce((sum, error) => sum + error * error, 0) / errors.length);
  const bias = errors.reduce((sum, error) => sum + error, 0) / errors.length;

  return {
    nStations: usable.length,
    mae: Math.round(mae * 10) / 10,
    rmse: Math.round(rmse * 10) / 10,
    bias: Math.round(bias * 10) / 10,
    perStation,
  };
}

/**
 * Sensitivity log: perturb each of the listed parameters by 20% and report how
 * often the chosen route changes. Used by docs/METHODOLOGY.md and the admin
 * overview; the actual route sampling happens in scripts/sensitivity.ts.
 */
export function perturb(value: number, fraction = 0.2, direction: 1 | -1 = 1): number {
  return value * (1 + fraction * direction);
}
