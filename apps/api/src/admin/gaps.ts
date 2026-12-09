import type { GapsResponse, MonitoringGapsResponse } from '@zephyr/shared';
import { MODE_BITS } from '@zephyr/shared';
import { cellToLatLng } from 'h3-js';
import { model } from '../config/model.js';
import type { RoadGraph } from '../engine/graph.js';
import type { TransitNetwork } from '../engine/transit.js';
import { airService } from '../services/air.js';
import { getStore } from '../db/store.js';
import { planarM } from '../util/geo.js';
import { filterFor, round, type Range } from './aggregate.js';
import { areaName } from '../services/localities.js';
import { chooseIntervention, type StopProximity } from './interventions.js';


function proximity(
  transit: TransitNetwork | null,
  lat: number,
  lon: number,
  hour: number,
): StopProximity {
  const out: StopProximity = {
    nearestBusM: null,
    nearestMetroM: null,
    busHeadwayMin: null,
    metroHeadwayMin: null,
  };
  if (!transit) return out;
  let nearestBus: { index: number; distance: number } | null = null;
  let nearestMetro: { index: number; distance: number } | null = null;
  for (const stop of transit.stops) {
    const distance = planarM(lat, lon, stop.lat, stop.lon);
    if (stop.metro) {
      if (!nearestMetro || distance < nearestMetro.distance) nearestMetro = { index: stop.index, distance };
    } else if (!nearestBus || distance < nearestBus.distance) {
      nearestBus = { index: stop.index, distance };
    }
  }
  if (nearestBus) {
    out.nearestBusM = Math.round(nearestBus.distance);
    out.busHeadwayMin = round(medianHeadway(transit, nearestBus.index, hour) / 60, 1);
  }
  if (nearestMetro) {
    out.nearestMetroM = Math.round(nearestMetro.distance);
    out.metroHeadwayMin = round(medianHeadway(transit, nearestMetro.index, hour) / 60, 1);
  }
  return out;
}

function medianHeadway(transit: TransitNetwork, stopIndex: number, hour: number): number {
  const patterns = transit.patternsByStop.get(stopIndex) ?? [];
  const headways = patterns
    .map((index) => transit.patterns[index]!)
    .map((pattern) => transit.headwaySeconds(pattern, hour))
    .filter((value) => value > 0)
    .sort((a, b) => a - b);
  if (headways.length === 0) return 900;
  return headways[Math.floor(headways.length / 2)]!;
}


/**
 * Transit gaps: zones where journeys needed a car, failed with NO_ROUTE_WITH_MODES,
 * or were forced away from transit. The intervention comes from the rule engine in
 * `interventions.ts`, never from the LLM.
 */
export async function buildTransitGaps(
  range: Range,
  graph: RoadGraph | null,
  transit: TransitNetwork | null,
): Promise<GapsResponse> {
  const store = getStore();
  const events = await store.getEvents(filterFor(range));
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(
      new Date(),
    ),
  );

  interface Accumulator {
    cell: string;
    journeys: number;
    failed: number;
    carOnly: number;
  }
  const cells = new Map<string, Accumulator>();
  const bump = (cell: string): Accumulator => {
    let entry = cells.get(cell);
    if (!entry) {
      entry = { cell, journeys: 0, failed: 0, carOnly: 0 };
      cells.set(cell, entry);
    }
    return entry;
  };

  for (const event of events) {
    const entry = bump(event.origin_cell);
    entry.journeys += 1;
    const wantedTransit = (event.modes_selected & (MODE_BITS.bus | MODE_BITS.metro)) !== 0;
    if (event.status === 'NO_ROUTE_WITH_MODES') entry.failed += 1;
    else if (wantedTransit && (event.modes_used & (MODE_BITS.bus | MODE_BITS.metro)) === 0) {
      entry.carOnly += 1;
    }
  }

  const k = model.privacy.kAnonymity.value;
  const gaps: GapsResponse['gaps'] = [];
  for (const entry of cells.values()) {
    if (entry.failed + entry.carOnly === 0) continue;
    if (entry.journeys < k) continue;
    const [lat, lon] = cellToLatLng(entry.cell);
    const near = proximity(transit, lat, lon, hour);
    const { intervention, reason } = chooseIntervention(near, transit !== null);

    gaps.push({
      cell: entry.cell,
      area: areaName(lat, lon, entry.cell),
      lat,
      lon,
      journeys: entry.journeys,
      failedJourneys: entry.failed,
      carOnlyJourneys: entry.carOnly,
      nearestBusM: near.nearestBusM,
      nearestMetroM: near.nearestMetroM,
      busHeadwayMin: near.busHeadwayMin,
      metroHeadwayMin: near.metroHeadwayMin,
      intervention,
      reason,
    });
  }

  gaps.sort((a, b) => b.failedJourneys + b.carOnlyJourneys - (a.failedJourneys + a.carOnlyJourneys));
  return { gaps: gaps.slice(0, 60), k };
}

/**
 * Monitoring gaps: high journey volume with low station coverage. Priority is
 * volume x (1 - coverage); the suggested sensor location is the cell centre.
 */
export async function buildMonitoringGaps(range: Range): Promise<MonitoringGapsResponse> {
  const store = getStore();
  const events = await store.getEvents(filterFor(range));
  interface Accumulator {
    cell: string;
    journeys: number;
    coverageSum: number;
    coverageCount: number;
    latSum: number;
    lonSum: number;
  }
  const cells = new Map<string, Accumulator>();
  for (const event of events) {
    if (event.status !== 'ok') continue;
    let entry = cells.get(event.origin_cell);
    if (!entry) {
      entry = { cell: event.origin_cell, journeys: 0, coverageSum: 0, coverageCount: 0, latSum: 0, lonSum: 0 };
      cells.set(event.origin_cell, entry);
    }
    entry.journeys += 1;
    if (event.station_coverage !== null) {
      entry.coverageSum += event.station_coverage;
      entry.coverageCount += 1;
    }
  }

  const gaps: MonitoringGapsResponse['gaps'] = [];
  for (const entry of cells.values()) {
    if (entry.journeys < model.privacy.kAnonymity.value) continue;
    const coverage = entry.coverageCount > 0 ? entry.coverageSum / entry.coverageCount : 0;
    if (coverage >= 0.5) continue;
    const [lat, lon] = cellToLatLng(entry.cell);
    let nearest: number | null = null;
    for (const station of airService.stations) {
      const distance = planarM(lat, lon, station.lat, station.lon);
      if (nearest === null || distance < nearest) nearest = distance;
    }
    gaps.push({
      cell: entry.cell,
      area: areaName(lat, lon, entry.cell),
      lat,
      lon,
      journeys: entry.journeys,
      stationCoverage: round(coverage, 2),
      nearestStationM: nearest === null ? null : Math.round(nearest),
      suggestedLat: lat,
      suggestedLon: lon,
      priority: Math.round(entry.journeys * (1 - coverage)),
    });
  }
  gaps.sort((a, b) => b.priority - a.priority);
  return { gaps: gaps.slice(0, 40), stationCount: airService.stationCount() };
}

/** Time-of-day and day-of-week demand with the average concentration in range. */
export async function buildPatterns(range: Range) {
  const store = getStore();
  const events = await store.getEvents(filterFor(range));
  const bandOrder = ['early', 'am_peak', 'midday', 'pm_peak', 'evening', 'night'];
  const bands = bandOrder.map((band, index) => {
    const subset = events.filter((event) => event.depart_band === band);
    const pm = subset.map((event) => event.avg_pm25 ?? 0).filter((value) => value > 0);
    const minutes = subset.map((event) => event.minutes ?? 0).filter((value) => value > 0);
    return {
      band,
      hourStart: [5, 8, 11, 16, 20, 23][index]!,
      hourEnd: [8, 11, 16, 20, 23, 5][index]!,
      journeys: subset.length,
      avgPm25: pm.length > 0 ? round(pm.reduce((a, b) => a + b, 0) / pm.length) : 0,
      avgMinutes: minutes.length > 0 ? round(minutes.reduce((a, b) => a + b, 0) / minutes.length) : 0,
    };
  });

  const weekdays = Array.from({ length: 7 }, (_, weekday) => {
    const subset = events.filter((event) => {
      const date = new Date(event.ts);
      const local = new Date(date.getTime() + 5.5 * 3600_000);
      return local.getUTCDay() === weekday;
    });
    const pm = subset.map((event) => event.avg_pm25 ?? 0).filter((value) => value > 0);
    return {
      weekday,
      journeys: subset.length,
      avgPm25: pm.length > 0 ? round(pm.reduce((a, b) => a + b, 0) / pm.length) : 0,
    };
  });

  return { bands, weekdays };
}
