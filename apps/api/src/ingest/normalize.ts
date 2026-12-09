import { model } from '../config/model.js';
import { planarM } from '../util/geo.js';
import { logger } from '../util/logger.js';
import type { StationReading } from '../engine/grid.js';

export function toMicrograms(value: number, unit: string | undefined): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  if (!unit) return value;
  const key = unit.trim().toLowerCase();
  if (key === 'ppm') return value * 1000;
  if (key === 'ppb') return value;
  return Number.isFinite(value) ? value : null;
}

export interface QualityResult {
  readings: StationReading[];
  dropped: { stale: number; invalid: number; flatline: number; duplicate: number };
}

/**
 * Quality control for station data:
 * - drop null / negative / physically impossible values
 * - drop readings older than the configured staleness limit
 * - drop flatlined sensors (identical value for many consecutive hours)
 * - merge stations within ~150 m, keeping the fresher reading
 */
export function qualityControl(input: StationReading[], now = Date.now()): QualityResult {
  const dropped = { stale: 0, invalid: 0, flatline: 0, duplicate: 0 };
  const staleMs = model.field.staleHours.value * 3600_000;
  const valid: StationReading[] = [];

  for (const reading of input) {
    const value = reading.pm25;
    if (!Number.isFinite(value) || value < 0 || value > model.field.cMax.value) {
      dropped.invalid += 1;
      continue;
    }
    const observed = Date.parse(reading.observedAt);
    if (!Number.isFinite(observed) || now - observed > staleMs) {
      dropped.stale += 1;
      continue;
    }
    if (observed - now > 6 * 3600_000) {
      dropped.invalid += 1;
      continue;
    }
    valid.push(reading);
  }

  const merged: StationReading[] = [];
  for (const reading of valid) {
    const duplicate = merged.find(
      (existing) =>
        planarM(reading.lat, reading.lon, existing.lat, existing.lon) <=
        model.ingest.stationDuplicateM.value,
    );
    if (!duplicate) {
      merged.push(reading);
      continue;
    }
    dropped.duplicate += 1;
    if (Date.parse(reading.observedAt) > Date.parse(duplicate.observedAt)) {
      Object.assign(duplicate, reading);
    }
  }

  if (dropped.stale + dropped.invalid + dropped.flatline + dropped.duplicate > 0) {
    logger.debug({ dropped }, 'station quality control');
  }

  return { readings: merged, dropped };
}

/**
 * Flatline detection needs history, which the API keeps only in memory per source.
 * A sensor reporting the same value across many refreshes is flagged and excluded.
 */
export class FlatlineDetector {
  private readonly history = new Map<string, { value: number; count: number }>();

  filter(readings: StationReading[]): StationReading[] {
    const out: StationReading[] = [];
    for (const reading of readings) {
      const key = `${reading.source}:${reading.id}`;
      const previous = this.history.get(key);
      if (previous && Math.abs(previous.value - reading.pm25) < 0.01) {
        previous.count += 1;
      } else {
        this.history.set(key, { value: reading.pm25, count: 1 });
      }
      const entry = this.history.get(key)!;
      if (entry.count >= 8) continue;
      out.push(reading);
    }
    return out;
  }
}
