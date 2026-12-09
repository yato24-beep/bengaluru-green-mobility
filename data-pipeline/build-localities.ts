/**
 * OSM PBF -> locality gazetteer for the admin dashboard.
 *
 * The dashboard groups journeys into H3 cells, and a raw cell id means nothing to a
 * reader. Reverse-geocoding every cell against a public service does not survive
 * contact with rate limits (Photon blocks bursts; Google Geocoding needs billing),
 * so we ship the names with the build instead: every OSM place node in the service
 * bbox, with its kind, in one small JSON file the API reads at runtime.
 *
 * Usage: npx tsx data-pipeline/build-localities.ts [pbf]
 */
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import parseOSM, { type OsmItem } from 'osm-pbf-parser';
import { log } from './lib/log.js';

const BBOX: [number, number, number, number] = [77.4, 12.78, 77.78, 13.16];

/** Finest first: a cell should be named after its neighbourhood, not the city. */
const PLACE_KINDS = [
  'neighbourhood',
  'quarter',
  'suburb',
  'city_district',
  'borough',
  'locality',
  'town',
  'village',
  'city',
];

interface Place {
  name: string;
  kind: string;
  lat: number;
  lon: number;
}

async function main(): Promise<void> {
  const started = Date.now();
  const work = resolve(process.cwd(), 'data-pipeline/work');
  const pbf = process.argv[2] ?? process.env.OSM_PBF ?? resolve(work, 'southern.osm.pbf');
  if (!existsSync(pbf)) throw new Error(`PBF not found: ${pbf}`);
  log(`reading ${((await stat(pbf)).size / 1_048_576).toFixed(0)} MB from ${pbf}`);

  const [minLon, minLat, maxLon, maxLat] = BBOX;
  const seen = new Set<string>();
  const places: Place[] = [];
  let batches = 0;
  let nodes = 0;

  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(pbf).pipe(parseOSM());
    stream.on('data', (items: OsmItem[]) => {
      stream.pause();
      try {
        batches += 1;
        for (const item of items) {
          if (item.type !== 'node' || item.lat === undefined || item.lon === undefined) continue;
          nodes += 1;
          const tags = item.tags as Record<string, string> | undefined;
          const kind = tags?.place;
          const name = tags?.name;
          if (!kind || !name || !PLACE_KINDS.includes(kind)) continue;
          const { lat, lon } = item;
          if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) continue;
          const key = `${kind}:${name.toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          places.push({ name: name.trim(), kind, lat, lon });
        }
        if (batches % 4000 === 0) log(`scan: ${nodes} nodes, ${places.length} places`);
        stream.resume();
      } catch (error) {
        reject(error);
      }
    });
    stream.on('end', () => resolvePromise());
    stream.on('error', (error) => reject(error));
  });

  places.sort((a, b) => a.name.localeCompare(b.name));
  const target = resolve(process.cwd(), 'apps/api/data/localities.json');
  await mkdir(resolve(process.cwd(), 'apps/api/data'), { recursive: true });
  await writeFile(
    target,
    `${JSON.stringify({ version: 1, bbox: BBOX, kinds: PLACE_KINDS, places }, null, 0)}\n`,
  );
  const counts: Record<string, number> = {};
  for (const place of places) counts[place.kind] = (counts[place.kind] ?? 0) + 1;
  log(`${places.length} places -> ${target}`);
  log(`kinds: ${JSON.stringify(counts)}`);
  log(`finished in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

main().catch((error) => {
  log(`build-localities failed: ${error instanceof Error ? error.stack : error}`);
  process.exit(1);
});
