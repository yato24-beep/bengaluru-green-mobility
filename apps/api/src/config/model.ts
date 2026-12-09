import type { ParamMeta } from '@zephyr/shared';

export interface Param<T = number> {
  value: T;
  unit: string;
  sourceUrl: string;
  status: 'measured' | 'literature' | 'assumption';
  note?: string;
}

export interface ModeProfileConfig {
  speedKmh: Param;
  inhalationM3h: Param;
  infiltration: Record<string, Param>;
  crossingPenaltyS?: Param;
  stepsFactor?: Param;
}

export interface ModelConfig {
  version: string;
  updated: string;
  notes?: string;
  service: {
    name: string;
    bbox: [number, number, number, number];
    center: [number, number];
    snapRadiusM: Param;
    carSnapRadiusM: Param;
  };
  field: {
    gridM: Param;
    idwPower: Param;
    radiusM: Param;
    decayD0M: Param;
    confidenceHigh: Param;
    confidenceMedium: Param;
    staleHours: Param;
    cMin: Param;
    cMax: Param;
  };
  road: {
    classFactor: Record<string, Param>;
    nearMajor: { a: Param; lambdaM: Param };
    greenB: Param;
    liveTrafficMin: Param;
    liveTrafficMax: Param;
    trafficProfile: Record<string, Param<number[]>>;
  };
  met: {
    windScale: Param;
    rainWashoutPerMm: Param;
    maxRainWashout: Param;
    humidityBeta: Param;
    humidityRefPct: Param;
    factorMin: Param;
    factorMax: Param;
  };
  modes: Record<'walk' | 'waiting' | 'bus' | 'metro' | 'car', ModeProfileConfig>;
  classSpeedKmh: Record<string, Param>;
  routing: {
    detourCap: Param;
    extraMinutes: Param;
    maxTransfers: Param;
    maxAccessM: Param;
    transferWalkM: Param;
    walkOnlyMaxKm: Param;
    carMinWidthM: Param;
    narrowLanePenaltyS: Param;
    corridorWidthM: Param;
    serviceMaxM: Param;
    transferDetourFactor: Param;
    minTransferS: Param;
    accessDetourFactor: Param;
    balancedWeights: Param<number[]>;
    similarityM: Param;
    latencyBudgetMs: Param;
    minTaggedSpeedKmh: Param;
  };
  privacy: { kAnonymity: Param; rawRetentionDays: Param };
  validation: { lowConfidenceMae: Param };
  insights: { dailyLlmBudget: Param; manualRefreshPerHour: Param; maxWords: Param };
  aqi: {
    pm25Breakpoints: Param<number[]>;
    indexRanges: Param<number[]>;
    bandLabels: Param<string[]>;
  };
  seed: { days: Param; journeysPerDay: Param; bootJourneyCap: Param };
  transit: {
    bandCount: Param;
    acBusShare: Param;
    shapeSnapToleranceM: Param;
    bandSpeedFactor: Param<number[]>;
    dwellS: Param;
  };
  ingest: {
    stationDuplicateM: Param;
    openAqTtlS: Param;
    weatherTtlS: Param;
    camsTtlS: Param;
    trafficTtlS: Param;
    requestTimeoutMs: Param;
  };
  /** Thresholds for the admin gap rule engine and the evidence builder. */
  admin: {
    busWalkM: Param;
    metroWalkM: Param;
    noTransitBusM: Param;
    noTransitMetroM: Param;
    frequentBusMin: Param;
    frequentMetroMin: Param;
    arterialShareMin: Param;
    majorRoadM: Param;
    slowWindMs: Param;
    sparseStationM: Param;
  };
}

export interface ModeMeta {
  id: 'walk' | 'bus' | 'metro' | 'car';
  label: string;
  color: { light: string; dark: string };
  dash: boolean;
  locked: boolean;
  description: string;
}

import { readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function readJson(fileName: string): unknown {
  const candidates = [
    resolve(here, fileName),
    resolve(here, 'config', fileName),
    resolve(process.cwd(), 'apps/api/src/config', fileName),
    resolve(process.cwd(), 'src/config', fileName),
    resolve(process.cwd(), 'config', fileName),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return JSON.parse(readFileSync(candidate, 'utf8'));
    }
  }
  throw new Error(`Config file ${fileName} not found. Looked in: ${candidates.join(', ')}`);
}

export const model = readJson('model.config.json') as ModelConfig;
export const modeMeta = (readJson('modes.json') as { modes: ModeMeta[] }).modes;

export const configError = (() => {
  const required = [
    'service.bbox',
    'field.gridM',
    'field.idwPower',
    'routing.detourCap',
    'aqi.pm25Breakpoints',
  ] as const;
  for (const path of required) {
    const parts = path.split('.');
    let node: any = model;
    for (const part of parts) node = node?.[part];
    if (node === undefined) return `model.config.json is missing ${path}`;
  }
  return null;
})();

/** Flatten the parameter tree for the admin parameters view. Every value is traceable. */
export function flattenParams(): ParamMeta[] {
  const out: ParamMeta[] = [];
  const walk = (group: string, node: unknown, keyPrefix = '') => {
    if (node === null || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (
      'value' in record &&
      'status' in record &&
      'sourceUrl' in record &&
      'unit' in record
    ) {
      out.push({
        key: keyPrefix || group,
        value: record.value as number | number[] | Record<string, number>,
        unit: String(record.unit),
        sourceUrl: String(record.sourceUrl),
        status: record.status as ParamMeta['status'],
        note: typeof record.note === 'string' ? record.note : undefined,
        group,
      });
      return;
    }
    for (const [key, child] of Object.entries(record)) {
      walk(group, child, keyPrefix ? `${keyPrefix}.${key}` : key);
    }
  };
  for (const [group, node] of Object.entries(model)) {
    if (group === 'version' || group === 'updated' || group === 'notes') continue;
    walk(group, node);
  }
  return out;
}

export const M_PER_DEG_LAT = 110_574;

export function bboxContains(lat: number, lon: number): boolean {
  const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
  return lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat;
}
