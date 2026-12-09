import { model } from '../config/model.js';
import { clamp } from '../util/geo.js';
import type { AirGrid } from './grid.js';

export interface MetContext {
  windMs: number;
  rainMm: number;
  humidityPct: number;
  /** Live congestion multiplier per class if TomTom is configured. */
  congestion?: Record<string, number> | null;
}

export type ExposureMode = 'walk' | 'bus' | 'metro' | 'car' | 'waiting';

export interface SegmentContext {
  className: string;
  dMajorM: number;
  greenPct: number;
}

/**
 * C_e(t) = clamp( C_bg * F_road * F_near * F_green * F_traffic * F_met, C_min, C_max )
 * Every factor reads its coefficient from model.config.json.
 */
export function segmentConcentration(
  segment: SegmentContext,
  mode: ExposureMode,
  grid: AirGrid,
  met: MetContext,
  lat: number,
  lon: number,
  hour: number,
): number {
  const background = grid.sample(lat, lon).pm25;

  const classFactor = model.road.classFactor[segment.className]?.value ?? 1;
  let nearFactor = 1;
  if (mode === 'walk' || mode === 'waiting') {
    const { a, lambdaM } = model.road.nearMajor;
    nearFactor = 1 + a.value * Math.exp(-Math.max(0, segment.dMajorM) / lambdaM.value);
  }
  const greenFactor = 1 - model.road.greenB.value * clamp(segment.greenPct, 0, 100) / 100;

  const profileKey =
    segment.className in model.road.trafficProfile ? segment.className : 'others';
  const profile = model.road.trafficProfile[profileKey]?.value ?? model.road.trafficProfile.others!.value;
  const live = met.congestion?.[segment.className];
  const trafficFactor =
    typeof live === 'number' && Number.isFinite(live)
      ? clamp(live, model.road.liveTrafficMin.value, model.road.liveTrafficMax.value)
      : (profile[hour] ?? 1);

  const windFactor = Math.exp(-Math.max(0, met.windMs) / model.met.windScale.value);
  const rainFactor =
    1 - clamp(met.rainMm * model.met.rainWashoutPerMm.value, 0, model.met.maxRainWashout.value);
  const humidityFactor =
    1 +
    model.met.humidityBeta.value *
      clamp((met.humidityPct - model.met.humidityRefPct.value) / 100, -0.5, 0.5);
  const metFactor = clamp(
    windFactor * rainFactor * humidityFactor,
    model.met.factorMin.value,
    model.met.factorMax.value,
  );

  const value =
    background * classFactor * nearFactor * greenFactor * trafficFactor * metFactor;

  return clamp(value, model.field.cMin.value, model.field.cMax.value);
}

export function inhalationRate(mode: ExposureMode): number {
  switch (mode) {
    case 'walk':
      return model.modes.walk.inhalationM3h.value;
    case 'waiting':
      return model.modes.waiting.inhalationM3h.value;
    case 'bus':
      return model.modes.bus.inhalationM3h.value;
    case 'metro':
      return model.modes.metro.inhalationM3h.value;
    case 'car':
      return model.modes.car.inhalationM3h.value;
  }
}

export function infiltration(mode: ExposureMode, environment?: string): number {
  const table = model.modes[mode].infiltration;
  if (environment && table[environment]) return table[environment]!.value;
  const first = Object.values(table)[0];
  return first?.value ?? 1;
}

/** Dose in micrograms inhaled: C (ug/m3) x IR (m3/h) x I x hours. */
export function doseFor(
  concentration: number,
  seconds: number,
  mode: ExposureMode,
  environment?: string,
): number {
  const hours = Math.max(0, seconds) / 3600;
  return concentration * inhalationRate(mode) * infiltration(mode, environment) * hours;
}

export function edgeSpeedKmh(className: string, tagSpeed: number | null): number {
  if (tagSpeed && Number.isFinite(tagSpeed) && tagSpeed > model.routing.minTaggedSpeedKmh.value) {
    return tagSpeed;
  }
  return model.classSpeedKmh[className]?.value ?? model.modes.car.speedKmh.value;
}
