import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { env } from '../config/env.js';
import { model } from '../config/model.js';
import { initStore } from '../db/store.js';
import { loadGraphBin } from '../engine/graph.js';
import { loadTransitBin, type TransitNetwork } from '../engine/transit.js';
import { airService } from '../services/air.js';
import { dataDir } from '../state.js';
import { logger } from '../util/logger.js';
import { seedSimulated } from './index.js';

async function main(): Promise<void> {
  // Bulk seed uses a direct (non-pooled) Neon connection; Neon recommends this for
  // long-running jobs. Falls back to DATABASE_URL with -pooler stripped, then pooled.
  const directUrl =
    env.DIRECT_DATABASE_URL ??
    (env.DATABASE_URL ? env.DATABASE_URL.replace('-pooler', '') : undefined);
  const store = await initStore(directUrl);
  const dir = dataDir();
  const graphPath = resolve(dir, 'graph.bin');
  if (!existsSync(graphPath)) {
    logger.error({ graphPath }, 'graph.bin is missing; run npm run data:graph or npm run fetch:data');
    process.exit(1);
  }

  const graph = await loadGraphBin(graphPath);
  let transit: TransitNetwork | null = null;
  const transitPath = resolve(dir, 'transit.bin');
  if (existsSync(transitPath)) {
    transit = await loadTransitBin(transitPath, model.routing.transferWalkM.value);
  }

  airService.attachGraph(() => graph);
  await airService.ensureFresh();
  if (!airService.grid) {
    logger.error('No air field could be built (no station or regional data).');
    process.exit(1);
  }

  const journeys = env.SEED_JOURNEYS ?? model.seed.journeysPerDay.value * model.seed.days.value;
  const result = await seedSimulated({
    journeys,
    days: model.seed.days.value,
    graph,
    transit,
    grid: airService.grid,
    verbose: true,
  });

  logger.info({ store: store.kind, ...result }, 'seed complete');
  await store.close();
  process.exit(0);
}

main().catch((error) => {
  logger.error({ error: error instanceof Error ? error.stack : error }, 'seed failed');
  process.exit(1);
});
