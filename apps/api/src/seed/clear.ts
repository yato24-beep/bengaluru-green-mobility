import { initStore } from '../db/store.js';
import { logger } from '../util/logger.js';

async function main(): Promise<void> {
  const store = await initStore();
  const removed = await store.clearSimulated();
  logger.info({ removed, store: store.kind }, 'simulated rows cleared');
  console.log(`Removed ${removed} simulated rows.`);
  await store.close();
  process.exit(0);
}

main().catch((error) => {
  logger.error({ error: error instanceof Error ? error.stack : error }, 'seed:clear failed');
  process.exit(1);
});
