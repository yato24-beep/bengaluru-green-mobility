import { model } from '../config/model.js';
import { clamp } from '../util/geo.js';

/**
 * India NAQI for PM2.5. Display only: routing always optimises concentration,
 * because AQI is non-linear and would distort the dose comparison.
 */
export function pm25ToAqi(pm25: number): number {
  const c = model.aqi.pm25Breakpoints.value;
  const i = model.aqi.indexRanges.value;
  if (!Number.isFinite(pm25) || pm25 <= c[0]!) return 0;
  for (let k = 0; k < c.length - 1; k += 1) {
    const cLo = c[k]!;
    const cHi = c[k + 1]!;
    if (pm25 <= cHi) {
      const iLo = i[k]!;
      const iHi = i[k + 1]!;
      const span = cHi - cLo;
      const ratio = span === 0 ? 0 : (pm25 - cLo) / span;
      return Math.round(iLo + ratio * (iHi - iLo));
    }
  }
  return i[i.length - 1]!;
}

/** Index of the NAQI band, 0 (Good) .. 5 (Severe). */
export function aqiBandIndex(pm25: number): number {
  const c = model.aqi.pm25Breakpoints.value;
  const bands = c.length - 1;
  for (let k = 0; k < bands; k += 1) {
    if (pm25 <= c[k + 1]!) return Math.min(k, model.aqi.bandLabels.value.length - 1);
  }
  return model.aqi.bandLabels.value.length - 1;
}

export function aqiBandLabel(pm25: number): string {
  return model.aqi.bandLabels.value[aqiBandIndex(pm25)] ?? 'Unknown';
}

export function bandForAqi(aqi: number): string {
  const ranges = model.aqi.indexRanges.value;
  const labels = model.aqi.bandLabels.value;
  for (let k = 0; k < ranges.length - 1; k += 1) {
    if (aqi <= ranges[k + 1]!) return labels[Math.min(k, labels.length - 1)] ?? 'Unknown';
  }
  return labels[labels.length - 1] ?? 'Unknown';
}

export function normalizeConcentration(pm25: number): number {
  return clamp(pm25, model.field.cMin.value, model.field.cMax.value);
}
