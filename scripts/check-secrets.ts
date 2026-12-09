/**
 * Proves that server-side credentials never reach the browser bundle or the repo.
 *
 * Reads the values from .env, then searches every tracked source file and the
 * built web output. It prints only file names and counts, never the secret.
 *
 * Usage: npm run check:secrets
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SERVER_KEYS = ['GROQ_API_KEY', 'TOMTOM_API_KEY', 'OPENAQ_API_KEY', 'DATAGOVIN_API_KEY'] as const;
const SKIP_DIRS = new Set(['node_modules', '.git', '.tmp', 'dist', 'coverage', '.vite']);
const SKIP_FILES = new Set(['.env', '.env.local', 'check-secrets.ts']);

function loadEnv(): Map<string, string> {
  const values = new Map<string, string>();
  const path = resolve('.env');
  if (!existsSync(path)) return values;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.+)\s*$/.exec(line);
    if (!match) continue;
    const value = match[2]!.trim().replace(/^["']|["']$/g, '');
    if (value) values.set(match[1]!, value);
  }
  return values;
}

function walk(dir: string, hits: Map<string, string[]>, secrets: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    const stat = statSync(full, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      walk(full, hits, secrets);
      continue;
    }
    if (SKIP_FILES.has(entry)) continue;
    if (stat.size > 8 * 1024 * 1024) continue;
    if (/\.(png|jpg|jpeg|webp|gif|zip|bin|pbf|geojsonseq)$/i.test(entry)) continue;
    let text: string;
    try {
      text = readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    for (const secret of secrets) {
      if (!text.includes(secret)) continue;
      const list = hits.get(secret) ?? [];
      list.push(full);
      hits.set(secret, list);
    }
  }
}

function main(): void {
  const envValues = loadEnv();
  const checked = SERVER_KEYS.map((name) => ({ name, value: envValues.get(name) ?? '' })).filter(
    (entry) => entry.value.length >= 8,
  );
  if (checked.length === 0) {
    console.log('No server keys found in .env; nothing to scan.');
    return;
  }

  const hits = new Map<string, string[]>();
  for (const entry of checked) walk('.', hits, [entry.value]);

  let leaked = 0;
  for (const entry of checked) {
    const files = (hits.get(entry.value) ?? []).filter(
      (file) => !file.replace(/\\/g, '/').startsWith('./.env'),
    );
    if (files.length === 0) {
      console.log(`${entry.name}: not found in any file (OK)`);
    } else {
      leaked += files.length;
      console.log(`${entry.name}: FOUND in ${files.length} file(s): ${files.join(', ')}`);
    }
  }

  // Build output is what actually ships; check it explicitly even if the repo scan is clean.
  const dist = resolve('apps/web/dist');
  if (!existsSync(dist)) {
    console.log('Web bundle not built yet: run npm run build:web before the final scan.');
  } else {
    const distHits = new Map<string, string[]>();
    for (const entry of checked) walk('apps/web/dist', distHits, [entry.value]);
    const count = [...distHits.values()].reduce((total, list) => total + list.length, 0);
    console.log(`apps/web/dist: ${count} secret occurrence(s)`);
    leaked += count;
  }

  console.log(leaked === 0 ? 'secret scan passed' : 'secret scan FAILED');
  process.exit(leaked === 0 ? 0 : 1);
}

main();
