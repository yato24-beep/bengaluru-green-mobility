/**
 * Builds merged BMTC + Namma Metro GTFS (with prefixed IDs, streamed line-by-line)
 * and parses it with minotor's `standardGtfsProfile` + `StraightLineTransferGenerator` (350m)
 * into weekday, Saturday, and Sunday binary timetables + StopsIndex.
 *
 * Run: `node packages/routing/graph/buildMinotorBundle.ts`
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';

const CACHE_DIR = path.resolve(process.cwd(), '.gtfs-cache');
const MERGED_DIR = path.join(CACHE_DIR, 'merged-gtfs');
const MERGED_ZIP = path.join(CACHE_DIR, 'merged-gtfs.zip');
const OUT_DIR = path.join(CACHE_DIR, 'minotor');
const HARD_MEM_MB = 512;

const FEEDS = [
  {
    prefix: 'bmtc',
    zipPath: path.join(CACHE_DIR, 'bmtc.zip'),
    extractDir: path.join(CACHE_DIR, 'bmtc'),
    url: 'https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/karnataka/bengaluru/bus.zip',
    licence: 'ODbL',
  },
  {
    prefix: 'metro',
    zipPath: path.join(CACHE_DIR, 'metro.zip'),
    extractDir: path.join(CACHE_DIR, 'metro'),
    url: 'https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/karnataka/bengaluru/metro.zip',
    licence: 'ODbL',
  },
] as const;

let peakRssMb = 0;
function checkMem(stage: string): number {
  const rssMb = process.memoryUsage().rss / (1024 * 1024);
  if (rssMb > peakRssMb) peakRssMb = rssMb;
  if (rssMb > HARD_MEM_MB) {
    throw new Error(`Memory cap exceeded at ${stage}: ${rssMb.toFixed(1)} MB > ${HARD_MEM_MB} MB`);
  }
  return rssMb;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function formatCsvField(val: string): string {
  if (val.includes(',') || val.includes('"') || val.includes('\n') || val.includes('\r')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

const PREFIX_COLS: Record<string, Set<string>> = {
  'agency.txt': new Set(['agency_id']),
  'stops.txt': new Set(['stop_id', 'parent_station']),
  'routes.txt': new Set(['route_id', 'agency_id']),
  'calendar.txt': new Set(['service_id']),
  'calendar_dates.txt': new Set(['service_id']),
  'trips.txt': new Set(['route_id', 'service_id', 'trip_id', 'shape_id']),
  'stop_times.txt': new Set(['trip_id', 'stop_id']),
  'transfers.txt': new Set(['from_stop_id', 'to_stop_id']),
  'frequencies.txt': new Set(['trip_id']),
};

const TARGET_FILES = Object.keys(PREFIX_COLS);

async function mergeGtfsStreaming(): Promise<void> {
  if (fs.existsSync(MERGED_DIR)) {
    fs.rmSync(MERGED_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(MERGED_DIR, { recursive: true });

  for (const fileName of TARGET_FILES) {
    const prefixSet = PREFIX_COLS[fileName]!;
    // Collect union of headers across feeds that have this file
    const allHeaders: string[] = [];
    const headerSet = new Set<string>();
    const existingFeeds: Array<{ prefix: string; filePath: string }> = [];

    for (const feed of FEEDS) {
      const fp = path.join(feed.extractDir, fileName);
      if (!fs.existsSync(fp)) continue;
      existingFeeds.push({ prefix: feed.prefix, filePath: fp });
      const rl = readline.createInterface({
        input: fs.createReadStream(fp, { encoding: 'utf8', highWaterMark: 16 * 1024 }),
        crlfDelay: Infinity,
      });
      for await (const line of rl) {
        if (!line.trim()) continue;
        const cols = parseCsvLine(line);
        for (const rawH of cols) {
          const h = rawH.replace(/^\uFEFF/, '').trim();
          if (!headerSet.has(h)) {
            headerSet.add(h);
            allHeaders.push(h);
          }
        }
        break;
      }
    }

    if (existingFeeds.length === 0) continue;

    const outPath = path.join(MERGED_DIR, fileName);
    const outStream = fs.createWriteStream(outPath, { encoding: 'utf8' });
    outStream.write(allHeaders.map(formatCsvField).join(',') + '\n');

    for (const { prefix, filePath } of existingFeeds) {
      const rl = readline.createInterface({
        input: fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 64 * 1024 }),
        crlfDelay: Infinity,
      });
      let feedHeaders: string[] | null = null;
      let colToOutIdx: number[] = [];
      let rows = 0;

      for await (const line of rl) {
        if (!line.trim()) continue;
        const cols = parseCsvLine(line);
        if (!feedHeaders) {
          feedHeaders = cols.map((h) => h.replace(/^\uFEFF/, '').trim());
          colToOutIdx = feedHeaders.map((h) => allHeaders.indexOf(h));
          continue;
        }
        const outCols = new Array<string>(allHeaders.length).fill('');
        for (let i = 0; i < feedHeaders.length; i++) {
          const h = feedHeaders[i]!;
          let val = cols[i] ?? '';
          if (val !== '' && prefixSet.has(h)) {
            val = `${prefix}:${val}`;
          }
          const targetIdx = colToOutIdx[i]!;
          if (targetIdx >= 0) outCols[targetIdx] = val;
        }
        const canContinue = outStream.write(outCols.map(formatCsvField).join(',') + '\n');
        if (!canContinue) {
          await new Promise<void>((resolve) => outStream.once('drain', resolve));
        }
        rows++;
        if (rows % 100_000 === 0) {
          checkMem(`merge ${fileName} (${prefix}, ${rows} rows)`);
        }
      }
    }

    await new Promise<void>((resolve, reject) => {
      outStream.end(() => resolve());
      outStream.on('error', reject);
    });
    checkMem(`merged ${fileName}`);
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

async function computeCrc32AndSize(filePath: string): Promise<{ crc: number; size: number }> {
  let crc = 0xffffffff;
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    const s = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    s.on('data', (chunk: Uint8Array | string) => {
      const buf = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
      size += buf.length;
      for (let i = 0; i < buf.length; i++) {
        crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
      }
    });
    s.on('end', () => resolve());
    s.on('error', reject);
  });
  return { crc: (crc ^ 0xffffffff) >>> 0, size };
}

/**
 * Streams files from `dirPath` into a standard STORE (method 0) ZIP archive
 * without holding any file in memory.
 */
async function writeZipFromDir(dirPath: string, zipPath: string, fileNames: string[]): Promise<void> {
  const out = fs.createWriteStream(zipPath);
  const encoder = new TextEncoder();
  const cdEntries: Uint8Array[] = [];
  let offset = 0;

  const writeBytes = async (buf: Uint8Array) => {
    const ok = out.write(buf);
    if (!ok) await new Promise<void>((r) => out.once('drain', r));
    offset += buf.length;
  };

  for (const name of fileNames) {
    const fp = path.join(dirPath, name);
    if (!fs.existsSync(fp)) continue;
    const { crc, size } = await computeCrc32AndSize(fp);
    const nameBytes = encoder.encode(name);
    const localOffset = offset;

    // Local file header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0, true); // flags
    lv.setUint16(8, 0, true); // compression: STORE (0)
    lv.setUint16(10, 0, true); // mod time
    lv.setUint16(12, 0x5421, true); // mod date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);
    await writeBytes(lfh);

    // Stream file body
    await new Promise<void>((resolve, reject) => {
      const s = fs.createReadStream(fp, { highWaterMark: 64 * 1024 });
      s.on('data', async (chunk: Uint8Array | string) => {
        const buf = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
        s.pause();
        await writeBytes(buf);
        s.resume();
      });
      s.on('end', () => resolve());
      s.on('error', reject);
    });

    // Central directory header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, localOffset, true);
    cdh.set(nameBytes, 46);
    cdEntries.push(cdh);
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const cdh of cdEntries) {
    await writeBytes(cdh);
    cdSize += cdh.length;
  }

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, cdEntries.length, true);
  ev.setUint16(10, cdEntries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  ev.setUint16(20, 0, true);
  await writeBytes(eocd);

  await new Promise<void>((resolve, reject) => {
    out.end(() => resolve());
    out.on('error', reject);
  });
}

export async function stepDownloadAndExtract(): Promise<number> {
  const { downloadAndHash, extractZip } = await import('./buildPilotBundle.ts');
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  for (const feed of FEEDS) {
    await downloadAndHash(feed.url, feed.zipPath);
    extractZip(feed.zipPath, feed.extractDir);
  }
  return checkMem('download-extract');
}

export async function stepStops(): Promise<{ stopsCount: number; peakRssMb: number }> {
  const { GtfsParser, StraightLineTransferGenerator, standardGtfsProfile } = await import('minotor/parser');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const transferGen = new StraightLineTransferGenerator({
    maxDistanceMeters: 350,
    walkingSpeedKmh: 4.5,
    detourFactor: 1.2,
    changePenaltyMinutes: 3,
  });
  const parser = new GtfsParser(MERGED_ZIP, standardGtfsProfile, transferGen);
  const stopsIndex = await parser.parseStops();
  const stopsCount = stopsIndex.size();
  fs.writeFileSync(path.join(OUT_DIR, 'stops.bin'), stopsIndex.serialize());
  const peak = checkMem('after parseStops');
  return { stopsCount, peakRssMb: peak };
}

export async function parseSingleDayTimetable(key: string, isoDate: string): Promise<{ bytes: number; peakRssMb: number }> {
  const { GtfsParser, StraightLineTransferGenerator, standardGtfsProfile } = await import('minotor/parser');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const transferGen = new StraightLineTransferGenerator({
    maxDistanceMeters: 350,
    walkingSpeedKmh: 4.5,
    detourFactor: 1.2,
    changePenaltyMinutes: 3,
  });
  const parser = new GtfsParser(MERGED_ZIP, standardGtfsProfile, transferGen);
  const tt = await parser.parseTimetable(new Date(isoDate));
  const bin = tt.serialize();
  fs.writeFileSync(path.join(OUT_DIR, `timetable-${key}.bin`), bin);
  const peak = checkMem(`after parseTimetable(${key})`);
  return { bytes: bin.byteLength, peakRssMb: peak };
}

/**
 * Thin launcher: runs download/extract, merge, zip, stops, and each day's
 * timetable in separate sequential child processes so parent + active child
 * stays strictly under 512 MB from a clean cache.
 */
export async function buildMinotorBundle(): Promise<{
  outDir: string;
  stopsCount: number;
  peakTreeRssMb: number;
}> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const scriptPath = path.resolve(process.cwd(), 'packages/routing/graph/buildMinotorBundle.ts');
  let peakTreeRssMb = 0;

  const runChild = (args: string[], label: string): string => {
    const out = execFileSync(
      process.execPath,
      ['--max-old-space-size=192', scriptPath, ...args],
      { encoding: 'utf8' }
    );
    const parentRssMb = process.memoryUsage().rss / (1024 * 1024);
    const m = out.match(/CHILD_PEAK_MB\s+([\d.]+)/);
    const childPeak = m ? Number(m[1]) : 0;
    const treeTotal = parentRssMb + childPeak;
    if (treeTotal > peakTreeRssMb) peakTreeRssMb = treeTotal;
    console.log(
      `  [${label}] parent=${parentRssMb.toFixed(1)} MB + child=${childPeak.toFixed(1)} MB = tree ${treeTotal.toFixed(1)} MB`
    );
    if (treeTotal > HARD_MEM_MB) {
      throw new Error(`Process-tree memory cap exceeded at ${label}: ${treeTotal.toFixed(1)} MB > ${HARD_MEM_MB} MB`);
    }
    return out;
  };

  console.log('Running buildMinotorBundle (thin sequential launcher)...');
  runChild(['--step', 'download-extract'], 'download-extract');
  runChild(['--step', 'merge'], 'merge');
  runChild(['--step', 'zip'], 'zip');
  const stopsOut = runChild(['--step', 'stops'], 'stops');
  const stopsMatch = stopsOut.match(/STOPS_COUNT\s+(\d+)/);
  const stopsCount = stopsMatch ? Number(stopsMatch[1]) : 0;

  const dates = [
    { key: 'weekday', iso: '2026-12-07T00:00:00Z' },
    { key: 'saturday', iso: '2026-12-12T00:00:00Z' },
    { key: 'sunday', iso: '2026-12-13T00:00:00Z' },
  ];

  const timetableSizes: Record<string, number> = {};
  for (const { key, iso } of dates) {
    const dayOut = runChild(['--step', 'parse-day', key, iso], `parse-day:${key}`);
    const m = dayOut.match(/TIMETABLE_BYTES\s+(\d+)/);
    if (m) timetableSizes[key] = Number(m[1]);
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    profile: 'standardGtfsProfile',
    transferRadiusMeters: 350,
    stopsCount,
    timetableBytes: timetableSizes,
    peakTreeRssMb: Math.round(peakTreeRssMb * 10) / 10,
    feeds: FEEDS.map((f) => ({ prefix: f.prefix, url: f.url, licence: f.licence })),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'minotor-manifest.json'), JSON.stringify(manifest, null, 2));

  return { outDir: OUT_DIR, stopsCount, peakTreeRssMb };
}

const isMain = process.argv[1]?.endsWith('buildMinotorBundle.ts');
if (isMain) {
  const step = process.argv[2] === '--step' ? process.argv[3] : null;
  if (step === 'download-extract') {
    stepDownloadAndExtract()
      .then((peak) => console.log(`CHILD_PEAK_MB ${peak.toFixed(1)}`))
      .catch((e) => {
        console.error(e);
        process.exit(1);
      });
  } else if (step === 'merge') {
    mergeGtfsStreaming()
      .then(() => console.log(`CHILD_PEAK_MB ${checkMem('merge').toFixed(1)}`))
      .catch((e) => {
        console.error(e);
        process.exit(1);
      });
  } else if (step === 'zip') {
    writeZipFromDir(MERGED_DIR, MERGED_ZIP, TARGET_FILES)
      .then(() => console.log(`CHILD_PEAK_MB ${checkMem('zip').toFixed(1)}`))
      .catch((e) => {
        console.error(e);
        process.exit(1);
      });
  } else if (step === 'stops') {
    stepStops()
      .then(({ stopsCount, peakRssMb: peak }) => {
        console.log(`STOPS_COUNT ${stopsCount}`);
        console.log(`CHILD_PEAK_MB ${peak.toFixed(1)}`);
      })
      .catch((e) => {
        console.error(e);
        process.exit(1);
      });
  } else if (step === 'parse-day' && process.argv[4] && process.argv[5]) {
    parseSingleDayTimetable(process.argv[4], process.argv[5])
      .then(({ bytes, peakRssMb: peak }) => {
        console.log(`TIMETABLE_BYTES ${bytes}`);
        console.log(`CHILD_PEAK_MB ${peak.toFixed(1)}`);
      })
      .catch((e) => {
        console.error(e);
        process.exit(1);
      });
  } else {
    buildMinotorBundle()
      .then((res) => {
        console.log('Minotor bundle built:', res.outDir);
        console.log(`Stops: ${res.stopsCount}, Process-tree Peak RSS: ${res.peakTreeRssMb.toFixed(1)} MB (limit ${HARD_MEM_MB} MB)`);
      })
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
  }
}
