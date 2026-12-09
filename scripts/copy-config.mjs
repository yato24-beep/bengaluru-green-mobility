import { copyFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const target = resolve(process.cwd(), 'dist/config');
await mkdir(target, { recursive: true });
for (const file of ['model.config.json', 'modes.json']) {
  await copyFile(resolve(process.cwd(), 'src/config', file), resolve(target, file));
}
console.log('copied config JSON into dist/config');
