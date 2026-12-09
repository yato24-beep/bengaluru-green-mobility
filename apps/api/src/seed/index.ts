import { EDGE_FLAG, MODE_BITS } from '@zephyr/shared';
import { model } from '../config/model.js';
import { buildCorridor } from '../engine/corridor.js';
import { planRoutes } from '../engine/search.js';
import { aqiBandLabel } from '../engine/aqi.js';
import type { RoadGraph } from '../engine/graph.js';
import type { TransitNetwork } from '../engine/transit.js';
import type { AirGrid } from '../engine/grid.js';
import { cellFor } from '../util/h3.js';
import { logger } from '../util/logger.js';
import { getStore, type TripEventRow } from '../db/store.js';
import { departBand } from '../events.js';

export interface SeedOptions {
  journeys?: number;
  days?: number;
  graph?: RoadGraph | null;
  transit?: TransitNetwork | null;
  grid?: AirGrid | null;
  verbose?: boolean;
}

const MODE_SETS: Array<Array<'bus' | 'metro' | 'car'>> = [
  ['bus'],
  ['bus', 'metro'],
  ['metro'],
  ['bus', 'car'],
  ['car'],
  ['bus', 'metro', 'car'],
];

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Simulated dashboard dataset. Origins and destinations are sampled from the real
 * road graph (residential streets in the morning, arterials and commercial streets
 * in the evening), then each journey runs through the real routing and exposure
 * engine so every number is consistent with the live model.
 *
 * Seeded rows always carry simulated = true and can be removed with npm run seed:clear.
 */
export async function seedSimulated(options: SeedOptions = {}): Promise<{
  inserted: number;
  failed: number;
  reason?: string;
}> {
  const graph = options.graph ?? null;
  const transit = options.transit ?? null;
  const grid = options.grid ?? null;
  if (!graph || !grid) {
    const reason = 'Simulated seeding needs the road graph and an air field. Run the data pipeline first.';
    logger.warn({ reason }, 'seed skipped');
    return { inserted: 0, failed: 0, reason };
  }

  const total = options.journeys ?? model.seed.journeysPerDay.value * model.seed.days.value;
  const days = options.days ?? model.seed.days.value;
  const random = mulberry32(20261207);
  const store = getStore();
  logger.info({ modelVersion: model?.version, store: store.kind }, 'seed starting');

  // Transit-stop density on a coarse ~1.1 km grid, used as the land-use proxy: real
  // demand pools around busy corridors instead of landing evenly on every street.
  const stopBins = new Map<string, number>();
  for (const stop of transit?.stops ?? []) {
    const key = `${Math.floor(stop.lat / 0.01)}|${Math.floor(stop.lon / 0.01)}`;
    stopBins.set(key, (stopBins.get(key) ?? 0) + 1);
  }
  const stopsNear = (lat: number, lon: number): number =>
    stopBins.get(`${Math.floor(lat / 0.01)}|${Math.floor(lon / 0.01)}`) ?? 0;

  const residentialNodes: number[] = [];
  const commercialNodes: number[] = [];
  const roadWeight = new Map<number, number>();
  const stride = Math.max(1, Math.floor(graph.nodeCount / 40000));
  for (let node = 0; node < graph.nodeCount; node += stride) {
    if (!graph.nodeHasAccess(node, EDGE_FLAG.WALK)) continue;
    const start = graph.outStart[node]!;
    const end = graph.outStart[node + 1]!;
    for (let i = start; i < end; i += 1) {
      const cls = graph.classOf(graph.outEdges[i]!);
      if (cls === 'residential' || cls === 'living_street') {
        residentialNodes.push(node);
      } else if (cls === 'tertiary' || cls === 'secondary' || cls === 'primary') {
        commercialNodes.push(node);
        roadWeight.set(node, cls === 'primary' ? 3 : cls === 'secondary' ? 2 : 1.5);
      }
      break;
    }
  }

  const origins = residentialNodes.length > 50 ? residentialNodes : commercialNodes;
  const destinations = commercialNodes.length > 50 ? commercialNodes : origins;
  if (origins.length === 0 || destinations.length === 0) {
    return { inserted: 0, failed: 0, reason: 'Graph has no usable residential or commercial nodes.' };
  }

  /** Weight: stop density plus road importance, capped so no single cell dominates. */
  const weightFor = (node: number): number => {
    const [lat, lon] = graph.nodeLatLon(node);
    const density = Math.min(stopsNear(lat, lon), 40);
    return Math.min(1 + density * 0.35 + (roadWeight.get(node) ?? 0), 16);
  };

  interface Weighted {
    nodes: number[];
    cumulative: number[];
    total: number;
  }

  const buildWeighted = (nodes: number[]): Weighted => {
    const cumulative: number[] = [];
    let total = 0;
    for (const node of nodes) {
      total += weightFor(node);
      cumulative.push(total);
    }
    return { nodes, cumulative, total };
  };

  /** Pick one node by weight, so busy areas get more journeys without one winning. */
  const pickNode = (weighted: Weighted, roll: number): number => {
    const target = roll * weighted.total;
    let low = 0;
    let high = weighted.cumulative.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (weighted.cumulative[mid]! < target) low = mid + 1;
      else high = mid;
    }
    return weighted.nodes[low] ?? weighted.nodes[0]!;
  };

  const originPool = buildWeighted(origins);
  const destinationPool = buildWeighted(destinations);

  const rows: TripEventRow[] = [];
  let failed = 0;
  const batch: TripEventRow[] = [];

  const flush = async () => {
    if (batch.length === 0) return;
    const rows = batch.splice(0, batch.length);
    let attempt = 0;
    const maxAttempts = 5;
    // Retry with exponential backoff: Neon connections can drop mid-bulk-insert.
    while (true) {
      try {
        await store.insertEvents(rows);
        return;
      } catch (error) {
        attempt += 1;
        if (attempt >= maxAttempts) {
          logger.error({ error: error instanceof Error ? error.message : error, attempt }, 'seed flush failed after retries');
          throw error;
        }
        const delay = Math.min(1000 * 2 ** (attempt - 1), 16_000);
        logger.warn({ attempt, delay, error: error instanceof Error ? error.message : error }, 'seed flush retrying');
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  };

  for (let index = 0; index < total; index += 1) {
    const dayOffset = Math.floor((index / total) * days);
    const date = new Date(Date.now() - dayOffset * 86_400_000);
    const weekday = date.getDay();
    const isWeekend = weekday === 0 || weekday === 6;
    const peak = isWeekend ? [10, 11, 12, 16, 17] : [8, 9, 10, 17, 18, 19];
    const hour = peak[Math.floor(random() * peak.length)]!;
    date.setHours(hour, Math.floor(random() * 60), 0, 0);

    // Morning trips go home -> work; evening trips reverse.
    const morning = hour < 12;
    const fromPool = morning ? originPool : destinationPool;
    const toPool = morning ? destinationPool : originPool;
    const originNode = pickNode(fromPool, random());
    let destinationNode = pickNode(toPool, random());
    // A retry must draw a fresh pair; falling back to the same node collapsed
    // demand onto one cell.
    for (let attempt = 0; attempt < 4 && destinationNode === originNode; attempt += 1) {
      destinationNode = pickNode(toPool, random());
    }
    if (destinationNode === originNode) continue;

    const [originLat, originLon] = graph.nodeLatLon(originNode);
    const [destinationLat, destinationLon] = graph.nodeLatLon(destinationNode);
    const modesList = MODE_SETS[Math.floor(random() * MODE_SETS.length)]!;
    const modes = {
      bus: modesList.includes('bus'),
      metro: modesList.includes('metro'),
      car: modesList.includes('car'),
    };

    const corridor = buildCorridor(graph, originLat, originLon, destinationLat, destinationLon);
    let result;
    try {
      result = planRoutes(
        {
          graph,
          transit: modes.bus || modes.metro ? transit : null,
          grid,
          met: { windMs: 2, rainMm: 0, humidityPct: 60 },
          hour,
          departAt: date,
          modes,
          corridor,
        },
        { node: originNode, lat: originLat, lon: originLon },
        { node: destinationNode, lat: destinationLat, lon: destinationLon },
        { originNodeCar: originNode, destinationNodeCar: destinationNode },
      );
    } catch (error) {
      failed += 1;
      if (options.verbose) {
        logger.debug({ error: error instanceof Error ? error.message : error }, 'seed journey failed');
      }
      continue;
    }

    const route = result.routes[0];
    let selectedBits = 0;
    for (const mode of modesList) {
      selectedBits |= MODE_BITS[mode];
    }
    let usedBits = 0;
    if (route) {
      for (const leg of route.legs) {
        if (leg.mode === 'bus') usedBits |= MODE_BITS.bus;
        if (leg.mode === 'metro') usedBits |= MODE_BITS.metro;
        if (leg.mode === 'car') usedBits |= MODE_BITS.car;
      }
    }
    const fastest = result.routes.find((candidate) => candidate.kinds.includes('fastest'));

    rows.push({
      ts: date.toISOString(),
      origin_cell: cellFor(originLat, originLon),
      dest_cell: cellFor(destinationLat, destinationLon),
      modes_selected: selectedBits,
      modes_used: usedBits,
      family: route?.family ?? 'none',
      depart_band: departBand(date),
      minutes: route ? route.totalMinutes : null,
      dose_ug: route ? route.totalDoseUg : null,
      baseline_minutes: fastest ? fastest.totalMinutes : null,
      baseline_dose_ug: fastest ? fastest.totalDoseUg : null,
      avg_pm25: route ? route.avgPm25 : null,
      station_coverage: result.confidence.stationCoverage,
      status: route ? 'ok' : 'NO_ROUTE_WITH_MODES',
      model_version: (model && model.version) || '1.0.0',
      simulated: true,
    });

    batch.push(rows[rows.length - 1]!);
    if (batch.length >= 250) {
      await flush();
      if (options.verbose) {
        logger.info({ done: index + 1, total, band: route ? aqiBandLabel(route.avgPm25) : 'n/a' }, 'seeding');
      }
    }
  }
  await flush();

  logger.info({ inserted: rows.length, failed, days }, 'simulated dataset seeded');
  return { inserted: rows.length, failed };
}
