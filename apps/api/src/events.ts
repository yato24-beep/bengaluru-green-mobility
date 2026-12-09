import type { Leg, Route, RouteResponse } from '@zephyr/shared';
import { MODE_BITS, bandIndexForHour, BAND_HOURS } from '@zephyr/shared';
import { cellFor } from './util/h3.js';
import { logger } from './util/logger.js';
import { getStore, type TripEventRow } from './db/store.js';
import { model } from './config/model.js';

export interface RouteEventInput {
  origin: { lat: number; lon: number };
  destination: { lat: number; lon: number };
  modes: string[];
  status: string;
  departAt: Date;
  response?: RouteResponse;
  simulated?: boolean;
}

function modesUsed(route: Route | undefined): number {
  if (!route) return 0;
  let bits = 0;
  for (const leg of route.legs as Leg[]) {
    if (leg.mode === 'bus') bits |= MODE_BITS.bus;
    if (leg.mode === 'metro') bits |= MODE_BITS.metro;
    if (leg.mode === 'car') bits |= MODE_BITS.car;
  }
  return bits;
}

function modesSelectedBitmask(modes: string[]): number {
  let bits = 0;
  for (const mode of modes) {
    if (mode === 'bus') bits |= MODE_BITS.bus;
    if (mode === 'metro') bits |= MODE_BITS.metro;
    if (mode === 'car') bits |= MODE_BITS.car;
  }
  return bits;
}

export function departBand(date: Date): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(date),
  );
  return BAND_HOURS[bandIndexForHour(hour)]?.band ?? 'midday';
}

/**
 * Anonymised trip event: H3 cells only, never raw coordinates, never an IP.
 * Called after the response is sent and never allowed to fail the request.
 */
export function recordRouteEvent(input: RouteEventInput): void {
  const route = input.response?.routes[0];
  const row: TripEventRow = {
    ts: new Date().toISOString(),
    origin_cell: cellFor(input.origin.lat, input.origin.lon),
    dest_cell: cellFor(input.destination.lat, input.destination.lon),
    modes_selected: modesSelectedBitmask(input.modes),
    modes_used: modesUsed(route),
    family: route?.family ?? 'none',
    depart_band: departBand(input.departAt),
    minutes: route ? route.totalMinutes : null,
    dose_ug: route ? route.totalDoseUg : null,
    baseline_minutes: input.response?.fastestMinutes ?? null,
    baseline_dose_ug: input.response?.routes.find((r) => r.kinds.includes('fastest'))?.totalDoseUg ?? null,
    avg_pm25: route ? route.avgPm25 : null,
    station_coverage: input.response?.confidence.stationCoverage ?? null,
    status: input.status,
    model_version: model.version,
    simulated: input.simulated ?? false,
  };

  buffer.push(row);
  if (buffer.length >= 100) void flushEvents();
  else if (!flushTimer) {
    flushTimer = setTimeout(() => void flushEvents(), 2000);
    flushTimer.unref?.();
  }
}

// One insert per request let a burst queue tens of thousands of writes behind the
// three-connection pool, and the request path's own reads then waited behind them.
let buffer: TripEventRow[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/** Writes the buffered event rows now; awaited on shutdown so nothing is lost. */
export async function flushEvents(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (buffer.length === 0) return;
  const rows = buffer;
  buffer = [];
  await getStore()
    .insertEvents(rows)
    .catch((error) => logger.warn({ error: error instanceof Error ? error.message : error }, 'event log failed'));
}

export function pendingEvents(): number {
  return buffer.length;
}
