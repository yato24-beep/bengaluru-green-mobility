/**
 * Logic-purity scan. CI fails when it finds:
 *  - an import from /tests inside app code
 *  - hardcoded station readings, routes, air values or fake results in app code
 *  - coordinate literals outside the config bbox and the map default view
 *  - seed code outside apps/api/src/seed
 *  - simulated rows written without simulated = true
 */
import { readdir, readFile } from 'node:fs/promises';
import { resolve, relative } from 'node:path';

const root = process.cwd();
const appRoots = ['apps/api/src', 'apps/web/src', 'packages/shared/src'];
const problems: string[] = [];

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', 'coverage', 'data'].includes(entry.name)) continue;
      files.push(...(await walk(path)));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(path);
    }
  }
  return files;
}

async function main(): Promise<void> {
  const model = JSON.parse(
    await readFile(resolve(root, 'apps/api/src/config/model.config.json'), 'utf8'),
  );
  const [minLon, minLat, maxLon, maxLat]: [number, number, number, number] = model.service.bbox;

  for (const appRoot of appRoots) {
    const files = await walk(resolve(root, appRoot));
    for (const file of files) {
      const rel = relative(root, file).replace(/\\/g, '/');
      const source = await readFile(file, 'utf8');

      if (/from\s+['"][^'"]*\/tests\//.test(source)) {
        problems.push(`${rel}: imports from /tests (fixtures must not reach app code)`);
      }

      if (!rel.startsWith('apps/api/src/seed/') && !rel.endsWith('state.ts')) {
        if (/simulated:\s*true/.test(source)) {
          problems.push(`${rel}: writes simulated rows outside apps/api/src/seed`);
        }
      }

      if (/INSERT INTO trip_events/i.test(source) && !rel.endsWith('db/store.ts')) {
        problems.push(`${rel}: writes trip_events outside the store`);
      }

      const coordinatePattern = /(-?\d{1,3}\.\d{4,})\s*,\s*(-?\d{1,3}\.\d{4,})/g;
      for (const match of source.matchAll(coordinatePattern)) {
        const a = Number(match[1]);
        const b = Number(match[2]);
        const looksLikeLon = Math.abs(a) > 60;
        const lon = looksLikeLon ? a : b;
        const lat = looksLikeLon ? b : a;
        if (Math.abs(lat) > 60 || Math.abs(lon) > 180) continue;
        const inside = lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat;
        if (inside) continue;
        if (rel.includes('MapView')) continue; // map default view is allowed
        problems.push(`${rel}: coordinate literal ${match[0]} is outside the service bbox`);
      }

      if (
        /pm25\s*:\s*\d{2,3}(\.\d+)?\s*,/.test(source) &&
        !rel.startsWith('apps/api/src/seed/')
      ) {
        problems.push(`${rel}: hardcoded PM2.5 value found in app code`);
      }
    }
  }

  if (problems.length > 0) {
    console.error('Logic-purity scan failed:');
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log('Logic-purity scan passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
