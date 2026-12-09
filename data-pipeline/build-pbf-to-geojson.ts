/**
 * OSM PBF -> clipped GeoJSON sequence, without osmium-tool.
 *
 * Pass 1 collects the ways we care about (roads, green/industrial landuse, rail) and
 * their node references. Pass 2 reads only the referenced nodes and writes one GeoJSON
 * feature per line, in the same shape `osmium export` produces, so build-graph.ts can
 * consume it with OSM_GEOJSON=<file>.
 *
 * Node coordinates are stored in sorted-reference order and resolved by binary search,
 * which keeps a 560 MB regional PBF inside a small heap.
 */
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import parseOSM, { type OsmItem } from 'osm-pbf-parser';
import { log } from './lib/log.js';

const BBOX: [number, number, number, number] = [77.4, 12.78, 77.78, 13.16];
const KEEP_TAGS = [
  'highway',
  'name',
  'oneway',
  'junction',
  'maxspeed',
  'width',
  'lanes',
  'tunnel',
  'bridge',
  'sidewalk',
  'access',
  'foot',
  'motor_vehicle',
  'vehicle',
  'service',
  'tracktype',
  'landuse',
  'leisure',
  'natural',
  'man_made',
  'railway',
  'area',
];

const GREEN_LANDUSE = new Set([
  'forest',
  'grass',
  'meadow',
  'park',
  'recreation_ground',
  'village_green',
  'farmland',
]);
const GREEN_LEISURE = new Set(['park', 'garden', 'nature_reserve', 'pitch']);
const INDUSTRIAL_LANDUSE = new Set(['industrial', 'construction', 'quarry', 'landfill', 'railway']);
const ROAD_HIGHWAYS = new Set([
  'motorway',
  'motorway_link',
  'trunk',
  'trunk_link',
  'primary',
  'primary_link',
  'secondary',
  'secondary_link',
  'tertiary',
  'tertiary_link',
  'unclassified',
  'residential',
  'living_street',
  'service',
  'pedestrian',
  'footway',
  'path',
  'cycleway',
  'steps',
  'track',
]);

interface KeptWay {
  id: number;
  refs: number[];
  tags: Record<string, string>;
  kind: 'road' | 'polygon' | 'rail';
}

function relevant(tags: Record<string, string>): KeptWay['kind'] | null {
  if (tags.highway && ROAD_HIGHWAYS.has(tags.highway)) return 'road';
  if (tags.railway === 'rail' || tags.railway === 'subway' || tags.railway === 'light_rail') return 'rail';
  const landuse = tags.landuse ?? '';
  const leisure = tags.leisure ?? '';
  const natural = tags.natural ?? '';
  if (
    GREEN_LANDUSE.has(landuse) ||
    GREEN_LEISURE.has(leisure) ||
    natural === 'wood' ||
    natural === 'scrub' ||
    INDUSTRIAL_LANDUSE.has(landuse) ||
    tags.man_made === 'works'
  ) {
    return 'polygon';
  }
  return null;
}

function trimTags(tags: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of KEEP_TAGS) {
    const value = tags[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

async function streamPbf(path: string, onItems: (items: OsmItem[]) => void): Promise<void> {
  // osm-pbf-parser is an older through-stream: drive it with events and backpressure.
  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(path).pipe(parseOSM());
    stream.on('data', (items: OsmItem[]) => {
      stream.pause();
      try {
        onItems(items);
        stream.resume();
      } catch (error) {
        reject(error);
      }
    });
    stream.on('end', () => resolvePromise());
    stream.on('error', (error) => reject(error));
  });
}

function lowerBound(sorted: Float64Array, value: number): number {
  let low = 0;
  let high = sorted.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (sorted[mid]! < value) low = mid + 1;
    else high = mid - 1;
  }
  return low;
}

async function main(): Promise<void> {
  const started = Date.now();
  const work = resolve(process.cwd(), 'data-pipeline/work');
  await mkdir(work, { recursive: true });
  const pbf = process.env.OSM_PBF ?? resolve(work, 'southern.osm.pbf');
  if (!existsSync(pbf)) throw new Error(`PBF not found: ${pbf}`);
  log(`reading ${(await stat(pbf)).size / 1_048_576} MB from ${pbf}`);

  const [minLon, minLat, maxLon, maxLat] = BBOX;

  // Pass 1: ways.
  const ways: KeptWay[] = [];
  let scanned = 0;
  let batches = 0;
  await streamPbf(pbf, (items) => {
    batches += 1;
    for (const item of items) {
      if (item.type !== 'way' || !item.tags || !item.refs) continue;
      scanned += 1;
      const kind = relevant(item.tags);
      if (!kind) continue;
      ways.push({ id: item.id, refs: item.refs, tags: trimTags(item.tags), kind });
    }
    if (batches % 4000 === 0) log(`scan 1: ${scanned} tagged ways, kept ${ways.length}`);
  });
  log(`${ways.length} candidate ways from ${scanned} total`);

  // Collect needed node ids, sorted and unique, for binary-search lookups.
  const needed: number[] = [];
  for (const way of ways) for (const ref of way.refs) needed.push(ref);
  needed.sort((a, b) => a - b);
  const unique: number[] = [];
  for (const id of needed) {
    if (unique.length === 0 || unique[unique.length - 1] !== id) unique.push(id);
  }
  const index = Float64Array.from(unique);
  log(`${index.length} unique node references`);

  // Pass 2: nodes in reference order.
  const lon = new Float64Array(index.length);
  const lat = new Float64Array(index.length);
  const filled = new Uint8Array(index.length);
  let nodes = 0;
  batches = 0;
  await streamPbf(pbf, (items) => {
    batches += 1;
    for (const item of items) {
      if (item.type !== 'node' || item.lat === undefined || item.lon === undefined) continue;
      nodes += 1;
      const at = lowerBound(index, item.id);
      if (at >= index.length || index[at] !== item.id) continue;
      lon[at] = item.lon;
      lat[at] = item.lat;
      filled[at] = 1;
    }
    if (batches % 4000 === 0) log(`scan 2: ${nodes} nodes read`);
  });
  log(`${nodes} nodes read, ${filled.reduce((sum, value) => sum + value, 0)} matched`);

  const coordOf = (ref: number): [number, number] | null => {
    const at = lowerBound(index, ref);
    if (at >= index.length || index[at] !== ref || filled[at] !== 1) return null;
    return [lon[at]!, lat[at]!];
  };

  // Write GeoJSON sequence, clipped to the bbox.
  const target = resolve(work, 'bengaluru.geojsonseq');
  const out = createWriteStream(target);
  let written = 0;
  let polygons = 0;

  for (const way of ways) {
    const coords: Array<[number, number]> = [];
    for (const ref of way.refs) {
      const coord = coordOf(ref);
      if (coord) coords.push(coord);
      else if (coords.length > 0) break;
    }
    if (coords.length < 2) continue;
    const inside = coords.some(
      ([x, y]) => x >= minLon && x <= maxLon && y >= minLat && y <= maxLat,
    );
    if (!inside) continue;

    const closed =
      coords.length > 3 &&
      coords[0]![0] === coords[coords.length - 1]![0] &&
      coords[0]![1] === coords[coords.length - 1]![1];
    const isPolygon = way.kind === 'polygon' && closed;
    const properties: Record<string, string | number> = { ...way.tags, '@id': `way/${way.id}` };
    if (way.kind === 'rail') properties.railway = way.tags.railway ?? 'rail';

    const feature = {
      type: 'Feature' as const,
      id: way.id,
      properties,
      geometry: isPolygon
        ? { type: 'Polygon' as const, coordinates: [coords] }
        : { type: 'LineString' as const, coordinates: coords },
    };
    out.write(`${JSON.stringify(feature)}\n`);
    written += 1;
    if (isPolygon) polygons += 1;
  }
  out.end();
  await new Promise<void>((resolvePromise) => out.on('close', () => resolvePromise()));

  log(`${written} features kept (${polygons} polygons) -> ${target}`);
  log(`finished in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

main().catch((error) => {
  log(`build-pbf-to-geojson failed: ${error instanceof Error ? error.stack : error}`);
  process.exit(1);
});
