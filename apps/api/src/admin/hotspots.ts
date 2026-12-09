import type { HotspotsResponse } from '@zephyr/shared';
import { cellToLatLng } from 'h3-js';
import type { RoadGraph } from '../engine/graph.js';
import { aqiBandLabel } from '../engine/aqi.js';
import { model } from '../config/model.js';
import { getStore } from '../db/store.js';
import { planarM } from '../util/geo.js';
import { filterFor, round, type Range } from './aggregate.js';
import { areaName } from '../services/localities.js';

/**
 * Exposure hotspots. Journey weight lands on the origin and destination cells
 * (the only cells a privacy-preserving event carries). Burden = average estimated
 * PM2.5 in the cell x journeys touching it. Cells below k are suppressed.
 */
export async function buildHotspots(
  range: Range,
  options: { band?: string; mode?: string; graph: RoadGraph | null } = { graph: null },
): Promise<HotspotsResponse> {
  const store = getStore();
  const events = await store.getEvents(
    filterFor(range, { band: options.band, mode: options.mode }),
  );

  interface CellAccumulator {
    cell: string;
    journeys: number;
    pmSum: number;
    pmCount: number;
    modes: Map<string, number>;
  }
  const cells = new Map<string, CellAccumulator>();

  const touch = (cell: string): CellAccumulator => {
    let entry = cells.get(cell);
    if (!entry) {
      entry = { cell, journeys: 0, pmSum: 0, pmCount: 0, modes: new Map() };
      cells.set(cell, entry);
    }
    return entry;
  };

  for (const event of events) {
    if (event.status !== 'ok') continue;
    const pm = event.avg_pm25 ?? 0;
    for (const cell of [event.origin_cell, event.dest_cell]) {
      const entry = touch(cell);
      entry.journeys += 1;
      if (pm > 0) {
        entry.pmSum += pm;
        entry.pmCount += 1;
      }
      const mode = event.family === 'transit' ? 'transit' : event.family;
      entry.modes.set(mode, (entry.modes.get(mode) ?? 0) + 1);
    }
  }

  const k = model.privacy.kAnonymity.value;
  let suppressed = 0;
  const result = [];
  for (const entry of cells.values()) {
    if (entry.journeys < k) {
      suppressed += 1;
      continue;
    }
    const [lat, lon] = cellToLatLng(entry.cell);
    const avgPm25 = entry.pmCount > 0 ? entry.pmSum / entry.pmCount : 0;
    result.push({
      cell: entry.cell,
      area: areaName(lat, lon, entry.cell),
      lat,
      lon,
      journeys: entry.journeys,
      avgPm25: round(avgPm25),
      burden: round(avgPm25 * entry.journeys, 0),
      band: aqiBandLabel(avgPm25),
      modes: [...entry.modes.entries()].map(([mode, count]) => ({ mode, count })),
      topRoadClasses: options.graph ? roadClassMix(options.graph, lat, lon) : [],
    });
  }

  result.sort((a, b) => b.burden - a.burden);
  return { cells: result.slice(0, 100), k, suppressedCells: suppressed };
}

/** Road-class mix within ~600 m of a cell centre, read from the real graph. */
export function roadClassMix(graph: RoadGraph, lat: number, lon: number): string[] {
  const counts = new Map<string, number>();
  const stride = Math.max(1, Math.floor(graph.edgeCount / 4000));
  for (let edge = 0; edge < graph.edgeCount; edge += stride) {
    const from = graph.edgeFrom[edge]!;
    const to = graph.edgeTo[edge]!;
    const edgeLat = (graph.lat[from]! + graph.lat[to]!) / 2 / 1e6;
    const edgeLon = (graph.lon[from]! + graph.lon[to]!) / 2 / 1e6;
    if (Math.abs(edgeLat - lat) > 0.006 || Math.abs(edgeLon - lon) > 0.006) continue;
    if (planarM(lat, lon, edgeLat, edgeLon) > 600) continue;
    const cls = graph.classOf(edge);
    counts.set(cls, (counts.get(cls) ?? 0) + graph.edgeLen[edge]!);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([cls]) => cls);
}
