import type { Evidence } from '@zephyr/shared';
import { MODE_BITS } from '@zephyr/shared';
import { cellToLatLng } from 'h3-js';
import { model } from '../config/model.js';
import { aqiBandLabel } from '../engine/aqi.js';
import type { RoadGraph } from '../engine/graph.js';
import type { TransitNetwork } from '../engine/transit.js';
import { airService } from '../services/air.js';
import { planarM } from '../util/geo.js';
import { round } from './aggregate.js';
import { areaName } from '../services/localities.js';
import type { TripEventRow } from '../db/store.js';

/** Bumped whenever the scoring rules change, so cached cards are rebuilt. */
export const EVIDENCE_VERSION = 3;

export interface HotspotInput {
  cell: string;
  lat: number;
  lon: number;
  journeys: number;
  avgPm25: number;
  band: string;
  events: TripEventRow[];
  graph: RoadGraph | null;
  transit: TransitNetwork | null;
}

/**
 * Deterministic evidence builder. Every number here is computed from the model,
 * the graph, the transit network or the live weather; the LLM may only rephrase
 * these keys, never add facts.
 */
export function buildEvidence(hotspot: HotspotInput): Evidence {
  const [lat, lon] = hotspot.lat && hotspot.lon ? [hotspot.lat, hotspot.lon] : cellToLatLng(hotspot.cell);
  const keys: Evidence['keys'] = [];
  const scored: Evidence['scored'] = [];

  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(
      new Date(),
    ),
  );
  const bandNames = model.aqi.bandLabels.value;
  const band = hotspot.band || aqiBandLabel(hotspot.avgPm25);

  keys.push({ key: 'journeys', label: 'Journeys in range', value: hotspot.journeys });
  keys.push({ key: 'avg_pm25', label: 'Average estimated PM2.5', value: round(hotspot.avgPm25), unit: 'µg/m³' });
  keys.push({ key: 'band', label: 'NAQI band', value: band });
  keys.push({ key: 'hour_band', label: 'Hour of day', value: `${hour}:00 IST` });

  // Road-class mix near the cell.
  const classLengths = new Map<string, number>();
  if (hotspot.graph) {
    const graph = hotspot.graph;
    const stride = Math.max(1, Math.floor(graph.edgeCount / 8000));
    for (let edge = 0; edge < graph.edgeCount; edge += stride) {
      const from = graph.edgeFrom[edge]!;
      const to = graph.edgeTo[edge]!;
      const edgeLat = (graph.lat[from]! + graph.lat[to]!) / 2 / 1e6;
      const edgeLon = (graph.lon[from]! + graph.lon[to]!) / 2 / 1e6;
      if (Math.abs(edgeLat - lat) > 0.006 || Math.abs(edgeLon - lon) > 0.006) continue;
      if (planarM(lat, lon, edgeLat, edgeLon) > 700) continue;
      const cls = graph.classOf(edge);
      classLengths.set(cls, (classLengths.get(cls) ?? 0) + graph.edgeLen[edge]!);
    }
  }
  const totalLength = [...classLengths.values()].reduce((sum, value) => sum + value, 0);
  const arterial = ['motorway', 'trunk', 'primary'].reduce(
    (sum, cls) => sum + (classLengths.get(cls) ?? 0),
    0,
  );
  const arterialShare = totalLength > 0 ? arterial / totalLength : 0;
  const topClass = [...classLengths.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'unclassified';
  keys.push({ key: 'road_class', label: 'Dominant road class', value: topClass });
  keys.push({ key: 'arterial_share', label: 'Arterial share within 700 m', value: round(arterialShare, 2) });

  // Distance to the nearest motorway/trunk/primary road: a dense residential cell can
  // sit beside a major corridor without the arterial share ever rising above a fifth.
  let nearestArterialM: number | null = null;
  if (hotspot.graph) {
    const graph = hotspot.graph;
    const arterialClasses = new Set(['motorway', 'trunk', 'primary']);
    const stride = Math.max(1, Math.floor(graph.edgeCount / 8000));
    for (let edge = 0; edge < graph.edgeCount; edge += stride) {
      if (!arterialClasses.has(graph.classOf(edge))) continue;
      const from = graph.edgeFrom[edge]!;
      const to = graph.edgeTo[edge]!;
      const edgeLat = (graph.lat[from]! + graph.lat[to]!) / 2 / 1e6;
      const edgeLon = (graph.lon[from]! + graph.lon[to]!) / 2 / 1e6;
      if (Math.abs(edgeLat - lat) > 0.02 || Math.abs(edgeLon - lon) > 0.02) continue;
      const distance = planarM(lat, lon, edgeLat, edgeLon);
      if (nearestArterialM === null || distance < nearestArterialM) nearestArterialM = distance;
    }
  }
  keys.push({
    key: 'nearest_arterial',
    label: 'Nearest major road',
    value: nearestArterialM === null ? -1 : Math.round(nearestArterialM),
    unit: 'm',
  });

  const met = airService.met;
  keys.push({ key: 'wind', label: 'Wind speed', value: round(met.windMs, 1), unit: 'm/s' });
  keys.push({ key: 'rain', label: 'Rain now', value: round(met.rainMm, 1), unit: 'mm' });
  keys.push({ key: 'humidity', label: 'Humidity', value: round(met.humidityPct, 0), unit: '%' });

  // Nearest monitoring station and its reading.
  let nearestStation: { name: string; distance: number; pm25: number } | null = null;
  for (const station of airService.stations) {
    const distance = planarM(lat, lon, station.lat, station.lon);
    if (!nearestStation || distance < nearestStation.distance) {
      nearestStation = { name: station.name, distance, pm25: station.pm25 };
    }
  }
  keys.push({
    key: 'station_distance',
    label: 'Distance to nearest station',
    value: nearestStation ? Math.round(nearestStation.distance) : -1,
    unit: 'm',
  });
  if (nearestStation) {
    keys.push({
      key: 'station_reading',
      label: `Reading at ${nearestStation.name}`,
      value: nearestStation.pm25,
      unit: 'µg/m³',
    });
  }

  // Transit access at the cell.
  let nearestBus: number | null = null;
  let nearestMetro: number | null = null;
  let headway = 0;
  if (hotspot.transit) {
    for (const stop of hotspot.transit.stops) {
      const distance = planarM(lat, lon, stop.lat, stop.lon);
      if (stop.metro) {
        if (nearestMetro === null || distance < nearestMetro) nearestMetro = distance;
      } else if (nearestBus === null || distance < nearestBus) {
        nearestBus = distance;
      }
    }
    if (nearestBus !== null) {
      const patterns = hotspot.transit.patterns.slice(0, 200);
      const headways = patterns.map((pattern) => hotspot.transit!.headwaySeconds(pattern, hour));
      headways.sort((a, b) => a - b);
      headway = headways[Math.floor(headways.length / 2)] ?? 0;
    }
  }
  keys.push({ key: 'nearest_bus', label: 'Nearest bus stop', value: nearestBus === null ? -1 : Math.round(nearestBus), unit: 'm' });
  keys.push({
    key: 'nearest_metro',
    label: 'Nearest metro station',
    value: nearestMetro === null ? -1 : Math.round(nearestMetro),
    unit: 'm',
  });
  keys.push({ key: 'bus_headway', label: 'Median bus headway', value: Math.round(headway / 60), unit: 'min' });

  const transitUsed = hotspot.events.filter(
    (event) => (event.modes_used & (MODE_BITS.bus | MODE_BITS.metro)) !== 0,
  ).length;

  const admin = model.admin;
  const caveats: string[] = [];

  // Rule-based scoring of likely contributors. Only physical features belong here:
  // monitor distance and sample size are data caveats, never presented as a cause.
  if (arterialShare > admin.arterialShareMin.value) {
    scored.push({
      key: 'arterial_share',
      label: 'Traffic on arterial roads',
      score: round(arterialShare * 2, 2),
      reason: `${Math.round(arterialShare * 100)}% of nearby road length is motorway, trunk or primary.`,
    });
  }
  if (nearestArterialM !== null && nearestArterialM <= admin.majorRoadM.value) {
    scored.push({
      key: 'nearest_arterial',
      label: 'Close to a major road',
      score: round(1 - nearestArterialM / admin.majorRoadM.value, 2),
      reason: `The nearest motorway, trunk or primary road is ${Math.round(nearestArterialM)} m from the cell centre.`,
    });
  }
  if (met.windMs < admin.slowWindMs.value) {
    scored.push({
      key: 'wind',
      label: 'Slow dispersion',
      score: round((admin.slowWindMs.value - met.windMs) / admin.slowWindMs.value, 2),
      reason: `Wind is ${round(met.windMs, 1)} m/s, below the ${admin.slowWindMs.value} m/s threshold for good dispersion.`,
    });
  }
  if (met.rainMm > 1) {
    scored.push({
      key: 'rain',
      label: 'Rain washout',
      score: 0.2,
      reason: 'Rain is scavenging particles, which lowers concentrations.',
    });
  }
  if (nearestStation && nearestStation.distance > admin.sparseStationM.value) {
    caveats.push(
      `The nearest air-quality monitor is ${(nearestStation.distance / 1000).toFixed(1)} km away, so this figure is modelled for the area rather than measured in it.`,
    );
  }
  if (hotspot.journeys < 20) {
    caveats.push(`Based on ${hotspot.journeys} journeys in this period, which is a small sample.`);
  }
  if (nearestBus !== null && nearestBus > admin.busWalkM.value) {
    scored.push({
      key: 'nearest_bus',
      label: 'Poor transit access',
      score: round(Math.min(1, nearestBus / 2000), 2),
      reason: `The nearest bus stop is ${Math.round(nearestBus)} m from the cell centre.`,
    });
  }
  if (hotspot.journeys > 0 && transitUsed / hotspot.journeys < 0.25) {
    scored.push({
      key: 'journeys',
      label: 'Car-dependent trips',
      score: round(1 - transitUsed / hotspot.journeys, 2),
      reason: `${Math.round((1 - transitUsed / hotspot.journeys) * 100)}% of journeys here did not use transit.`,
    });
  }
  if (bandNames.indexOf(band) >= 3) {
    scored.push({
      key: 'band',
      label: 'High background concentration',
      score: 0.5,
      reason: `The estimated band is ${band}.`,
    });
  }

  scored.sort((a, b) => b.score - a.score);

  return {
    cell: hotspot.cell,
    area: areaName(lat, lon, hotspot.cell),
    version: EVIDENCE_VERSION,
    lat,
    lon,
    keys,
    scored: scored.slice(0, 5),
    caveats,
    band,
    timeBand: `${hour}:00 IST`,
  };
}
