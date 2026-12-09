import type { AdminSummary, Upstream } from '@zephyr/shared';
import { MODE_BITS } from '@zephyr/shared';
import { getStore, type EventFilter } from '../db/store.js';
import { airService } from '../services/air.js';

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

export function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export interface Range {
  from: string;
  to: string;
}

export function defaultRange(from?: string, to?: string): Range {
  const end = to ? new Date(to) : new Date();
  const start = from ? new Date(from) : new Date(end.getTime() - 30 * 86_400_000);
  return { from: start.toISOString(), to: end.toISOString() };
}

export function filterFor(range: Range, extra: Partial<EventFilter> = {}): EventFilter {
  return { from: range.from, to: range.to, limit: 100_000, ...extra };
}

export async function buildSummary(range: Range): Promise<AdminSummary> {
  const store = getStore();
  const events = await store.getEvents(filterFor(range));
  const okEvents = events.filter((event) => event.status === 'ok');
  const simulated = events.filter((event) => event.simulated).length;

  const reductions: number[] = [];
  const minutes: number[] = [];
  for (const event of okEvents) {
    if (event.minutes !== null) minutes.push(event.minutes);
    if (
      event.baseline_dose_ug !== null &&
      event.dose_ug !== null &&
      event.baseline_dose_ug > 0.5
    ) {
      reductions.push(((event.baseline_dose_ug - event.dose_ug) / event.baseline_dose_ug) * 100);
    }
  }

  const familyCounts = new Map<string, number>();
  for (const event of events) familyCounts.set(event.family, (familyCounts.get(event.family) ?? 0) + 1);

  const transitSelected = events.filter((event) => (event.modes_selected & (MODE_BITS.bus | MODE_BITS.metro)) !== 0);
  const transitUsed = transitSelected.filter((event) => (event.modes_used & (MODE_BITS.bus | MODE_BITS.metro)) !== 0);

  const statusCounts = new Map<string, number>();
  for (const event of events) statusCounts.set(event.status, (statusCounts.get(event.status) ?? 0) + 1);

  const validation = await store.latestValidation();
  const upstream: Upstream[] = airService.upstreamStatuses();

  return {
    range,
    journeys: events.length,
    simulatedShare: events.length > 0 ? round(simulated / events.length, 2) : 0,
    medianExposureReductionPct: round(median(reductions), 1),
    medianMinutes: round(median(minutes), 1),
    modeShares: [...familyCounts.entries()].map(([mode, count]) => ({
      mode,
      count,
      share: events.length > 0 ? round(count / events.length, 2) : 0,
    })),
    noCleanTransitShare:
      transitSelected.length > 0 ? round(1 - transitUsed.length / transitSelected.length, 2) : 0,
    errorRate: events.length > 0 ? round((events.length - okEvents.length) / events.length, 3) : 0,
    statusCounts: [...statusCounts.entries()].map(([status, count]) => ({ status, count })),
    validation: validation
      ? {
          mae: validation.mae,
          rmse: validation.rmse,
          bias: validation.bias,
          nStations: validation.n_stations,
        }
      : null,
    stations: airService.stationCount(),
    upstream,
    dataAsOf: airService.updatedAtIso(),
  };
}
