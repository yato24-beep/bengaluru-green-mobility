/**
 * Streaming pilot-area GTFS converter for real BMTC + Namma Metro feeds.
 * Streams large CSVs (`stop_times.txt`) line-by-line to stay well below 512 MB RSS.
 * Raw ZIPs and extracted files are stored in `.gtfs-cache/` (gitignored).
 *
 * Run: `node packages/routing/graph/buildPilotBundle.ts`
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { inflateRawSync } from 'node:zlib';
import type {
  AgencyManifestEntry,
  RouteMetadata,
  SerializedTransitBundle,
  ServiceCalendarEntry,
  StopRecord,
  TransitModeCode,
  TripMetadata,
  WalkTransfer,
} from './bundle.types';

export const PILOT_BBOX = {
  latMin: 12.925,
  latMax: 12.99,
  lonMin: 77.565,
  lonMax: 77.665,
};

const FEEDS = [
  {
    id: 'bmtc',
    name: 'BMTC (Bengaluru Metropolitan Transport Corporation)',
    url: 'https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/karnataka/bengaluru/bus.zip',
    mode: 'bus' as const,
    modeCode: 0 as TransitModeCode,
    feedStart: '2026-11-09',
    feedEnd: '2027-11-09',
    licence: 'ODbL',
    notes: 'Reclaim.city India_GTFS (upstream Vonter/bmtc-gtfs + BMTC app routes). Unofficial.',
  },
  {
    id: 'bmrcl',
    name: 'Namma Metro (BMRCL)',
    url: 'https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/karnataka/bengaluru/metro.zip',
    mode: 'metro' as const,
    modeCode: 1 as TransitModeCode,
    feedStart: '2026-12-04',
    feedEnd: '2027-12-04',
    licence: 'ODbL',
    notes: 'Reclaim.city Bengaluru Metro GTFS (operator timetables + OSM). Unofficial.',
  },
];

const CACHE_DIR = path.resolve(process.cwd(), '.gtfs-cache');
const OUT_FILE = path.join(CACHE_DIR, 'pilot-bengaluru-bundle.json');
const HARD_MEM_MB = 512;

let peakRssMb = 0;
function checkMemory(stage: string): number {
  const rssMb = process.memoryUsage().rss / (1024 * 1024);
  if (rssMb > peakRssMb) peakRssMb = rssMb;
  if (rssMb > HARD_MEM_MB) {
    throw new Error(`Memory cap exceeded at ${stage}: ${rssMb.toFixed(1)} MB > ${HARD_MEM_MB} MB`);
  }
  return rssMb;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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

async function streamCsv(
  filePath: string,
  onRow: (row: Record<string, string>) => void
): Promise<number> {
  if (!fs.existsSync(filePath)) return 0;
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 64 * 1024 }),
    crlfDelay: Infinity,
  });

  let headers: string[] | null = null;
  let count = 0;

  for await (const line of rl) {
    if (!line.trim()) continue;
    const cols = parseCsvLine(line);
    if (!headers) {
      headers = cols.map((h) => h.replace(/^\uFEFF/, '').trim());
      continue;
    }
    const row: Record<string, string> = {};
    for (let i = 0; i < headers.length; i++) {
      row[headers[i]!] = cols[i] ?? '';
    }
    onRow(row);
    count++;
    if (count % 50_000 === 0) {
      checkMemory(`stream ${path.basename(filePath)} (${count} rows)`);
    }
  }
  return count;
}

function parseGtfsTimeSec(hms: string): number | null {
  const parts = hms.trim().split(':');
  if (parts.length !== 3) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = Number(parts[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return null;
  return h * 3600 + m * 60 + s;
}

function normalizeYmd(gtfsDate: string): string {
  const clean = gtfsDate.trim();
  if (clean.length !== 8) return clean;
  return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
}

export async function downloadAndHash(url: string, destPath: string): Promise<{ sha256: string; downloadedAt: string }> {
  if (!fs.existsSync(destPath)) {
    console.log(`Downloading ${url} ...`);
    const res = await fetch(url);
    if (!res.ok || !res.body) {
      throw new Error(`Failed to download ${url}: ${res.status} ${res.statusText}`);
    }
    const fileStream = fs.createWriteStream(destPath);
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      fileStream.write(value);
    }
    await new Promise<void>((resolve, reject) => {
      fileStream.end(() => resolve());
      fileStream.on('error', reject);
    });
  }

  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const s = fs.createReadStream(destPath);
    s.on('data', (chunk) => hash.update(chunk));
    s.on('end', () => resolve());
    s.on('error', reject);
  });

  const stat = fs.statSync(destPath);
  return { sha256: hash.digest('hex'), downloadedAt: stat.mtime.toISOString() };
}

/**
 * Pure Node.js cross-platform ZIP extractor (works on Windows, macOS, and Linux
 * with zero external dependencies). Reads only the central directory and extracts
 * needed `.txt` GTFS files one at a time to keep memory low.
 */
export function extractZip(zipPath: string, outDir: string): void {
  const marker = path.join(outDir, 'stops.txt');
  if (fs.existsSync(marker)) return;
  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outDir, { recursive: true });

  const fileSize = fs.statSync(zipPath).size;
  const fd = fs.openSync(zipPath, 'r');
  try {
    // 1. Locate End of Central Directory (EOCD) in last 65KB
    const tailLen = Math.min(fileSize, 65557);
    const tailBuf = new Uint8Array(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, fileSize - tailLen);
    const tailView = new DataView(tailBuf.buffer, tailBuf.byteOffset, tailBuf.byteLength);

    let eocdPos = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tailView.getUint32(i, true) === 0x06054b50) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos === -1) {
      throw new Error(`Invalid ZIP (EOCD not found): ${zipPath}`);
    }

    const cdSize = tailView.getUint32(eocdPos + 12, true);
    const cdOffset = tailView.getUint32(eocdPos + 16, true);
    const cdBuf = new Uint8Array(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);
    const cdView = new DataView(cdBuf.buffer, cdBuf.byteOffset, cdBuf.byteLength);

    const decoder = new TextDecoder('utf8');
    let offset = 0;

    while (offset + 46 <= cdSize) {
      if (cdView.getUint32(offset, true) !== 0x02014b50) break;
      const compressionMethod = cdView.getUint16(offset + 10, true);
      const compressedSize = cdView.getUint32(offset + 20, true);
      const nameLen = cdView.getUint16(offset + 28, true);
      const extraLen = cdView.getUint16(offset + 30, true);
      const commentLen = cdView.getUint16(offset + 32, true);
      const localHeaderOffset = cdView.getUint32(offset + 42, true);

      const entryName = decoder.decode(cdBuf.subarray(offset + 46, offset + 46 + nameLen));
      offset += 46 + nameLen + extraLen + commentLen;

      if (entryName.endsWith('/') || !entryName.endsWith('.txt')) continue;
      const safeName = path.basename(entryName);

      // Read local file header to find exact data start
      const lfh = new Uint8Array(30);
      fs.readSync(fd, lfh, 0, 30, localHeaderOffset);
      const lfhView = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
      const lfhNameLen = lfhView.getUint16(26, true);
      const lfhExtraLen = lfhView.getUint16(28, true);
      const dataOffset = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;

      const compBuf = new Uint8Array(compressedSize);
      fs.readSync(fd, compBuf, 0, compressedSize, dataOffset);

      let outData: Uint8Array;
      if (compressionMethod === 0) {
        outData = compBuf;
      } else if (compressionMethod === 8) {
        outData = inflateRawSync(compBuf);
      } else {
        throw new Error(`Unsupported ZIP compression method ${compressionMethod} for ${entryName}`);
      }

      fs.writeFileSync(path.join(outDir, safeName), outData);
    }
  } finally {
    fs.closeSync(fd);
  }
}

export async function buildPilotBundle(): Promise<{
  outFile: string;
  bundle: SerializedTransitBundle;
  peakRssMb: number;
}> {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  checkMemory('start');

  const stops: StopRecord[] = [];
  const stopKeyToIdx = new Map<string, number>();
  const routes: RouteMetadata[] = [];
  const trips: TripMetadata[] = [];
  const services: ServiceCalendarEntry[] = [];
  const agencies: AgencyManifestEntry[] = [];

  const fromStop: number[] = [];
  const toStop: number[] = [];
  const depSec: number[] = [];
  const arrSec: number[] = [];
  const tripIdxArr: number[] = [];
  const routeIdxArr: number[] = [];
  const serviceIdxArr: number[] = [];
  const modeArr: TransitModeCode[] = [];
  const distanceMetersArr: number[] = [];
  const isFrequencyEstimateArr: number[] = [];

  for (const feed of FEEDS) {
    const zipPath = path.join(CACHE_DIR, `${feed.id}.zip`);
    const extractDir = path.join(CACHE_DIR, feed.id);

    const { sha256, downloadedAt } = await downloadAndHash(feed.url, zipPath);
    extractZip(zipPath, extractDir);
    checkMemory(`extracted ${feed.id}`);

    agencies.push({
      id: feed.id.toUpperCase(),
      name: feed.name,
      url: feed.url,
      downloadedAt,
      feedStart: feed.feedStart,
      feedEnd: feed.feedEnd,
      licence: feed.licence,
      sha256,
      notes: feed.notes,
    });

    // 1. Stream stops.txt, keep only stops in PILOT_BBOX
    await streamCsv(path.join(extractDir, 'stops.txt'), (row) => {
      const lat = Number(row.stop_lat);
      const lon = Number(row.stop_lon);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < PILOT_BBOX.latMin ||
        lat > PILOT_BBOX.latMax ||
        lon < PILOT_BBOX.lonMin ||
        lon > PILOT_BBOX.lonMax
      ) {
        return;
      }
      const key = `${feed.id}:${row.stop_id}`;
      if (!stopKeyToIdx.has(key)) {
        const idx = stops.length;
        stopKeyToIdx.set(key, idx);
        stops.push({
          id: idx,
          gtfsStopId: key,
          name: (row.stop_name || row.stop_id || key).trim(),
          lat,
          lon,
          modes: [feed.mode],
        });
      }
    });

    // 2. Stream calendar.txt & calendar_dates.txt
    const svcMap = new Map<string, number>();
    const ensureSvc = (gtfsSvcId: string): number => {
      const key = `${feed.id}:${gtfsSvcId}`;
      const existing = svcMap.get(key);
      if (existing !== undefined) return existing;
      const idx = services.length;
      svcMap.set(key, idx);
      services.push({
        serviceIdx: idx,
        gtfsServiceId: key,
        startDate: feed.feedStart,
        endDate: feed.feedEnd,
        weekdays: [false, false, false, false, false, false, false],
        addedDates: [],
        removedDates: [],
      });
      return idx;
    };

    await streamCsv(path.join(extractDir, 'calendar.txt'), (row) => {
      const idx = ensureSvc(row.service_id ?? '');
      const svc = services[idx]!;
      svc.startDate = normalizeYmd(row.start_date || feed.feedStart);
      svc.endDate = normalizeYmd(row.end_date || feed.feedEnd);
      svc.weekdays = [
        row.monday === '1',
        row.tuesday === '1',
        row.wednesday === '1',
        row.thursday === '1',
        row.friday === '1',
        row.saturday === '1',
        row.sunday === '1',
      ];
    });

    await streamCsv(path.join(extractDir, 'calendar_dates.txt'), (row) => {
      const idx = ensureSvc(row.service_id ?? '');
      const svc = services[idx]!;
      const d = normalizeYmd(row.date ?? '');
      if (row.exception_type === '1') svc.addedDates.push(d);
      else if (row.exception_type === '2') svc.removedDates.push(d);
    });

    // 3. Stream routes.txt
    const routeMap = new Map<string, number>();
    await streamCsv(path.join(extractDir, 'routes.txt'), (row) => {
      const rId = row.route_id ?? '';
      const key = `${feed.id}:${rId}`;
      if (!routeMap.has(key)) {
        const idx = routes.length;
        routeMap.set(key, idx);
        routes.push({
          routeIdx: idx,
          gtfsRouteId: key,
          shortName: (row.route_short_name || rId).trim(),
          longName: (row.route_long_name || row.route_short_name || rId).trim(),
          mode: feed.mode,
          agencyId: feed.id.toUpperCase(),
        });
      }
    });

    // 4. Stream trips.txt
    const tripMap = new Map<string, { tripIdx: number; routeIdx: number; serviceIdx: number }>();
    await streamCsv(path.join(extractDir, 'trips.txt'), (row) => {
      const tId = row.trip_id ?? '';
      const rIdx = routeMap.get(`${feed.id}:${row.route_id ?? ''}`);
      if (rIdx === undefined) return;
      const sIdx = ensureSvc(row.service_id ?? '');
      const tIdx = trips.length;
      trips.push({
        tripIdx: tIdx,
        gtfsTripId: `${feed.id}:${tId}`,
        routeIdx: rIdx,
        serviceIdx: sIdx,
        headsign: row.trip_headsign?.trim() || undefined,
      });
      tripMap.set(tId, { tripIdx: tIdx, routeIdx: rIdx, serviceIdx: sIdx });
    });

    // Check frequencies.txt if present
    const freqTripSet = new Set<string>();
    await streamCsv(path.join(extractDir, 'frequencies.txt'), (row) => {
      if (row.trip_id) freqTripSet.add(row.trip_id);
    });

    // 5. Stream stop_times.txt line-by-line (never buffers full file!)
    let prevTripRaw = '';
    let prevSeq = -1;
    let prevStopIdx: number | undefined = undefined;
    let prevDepSec = 0;

    await streamCsv(path.join(extractDir, 'stop_times.txt'), (row) => {
      const tRaw = row.trip_id ?? '';
      const seq = Number(row.stop_sequence ?? 0);
      const curStopIdx = stopKeyToIdx.get(`${feed.id}:${row.stop_id ?? ''}`);
      const arr = parseGtfsTimeSec(row.arrival_time || row.departure_time || '');
      const dep = parseGtfsTimeSec(row.departure_time || row.arrival_time || '');

      if (
        tRaw === prevTripRaw &&
        seq > prevSeq &&
        prevStopIdx !== undefined &&
        curStopIdx !== undefined &&
        prevStopIdx !== curStopIdx &&
        arr !== null &&
        dep !== null &&
        arr >= prevDepSec
      ) {
        const tMeta = tripMap.get(tRaw);
        if (tMeta) {
          const s1 = stops[prevStopIdx]!;
          const s2 = stops[curStopIdx]!;
          const dist = Math.max(50, Math.round(haversineMeters(s1.lat, s1.lon, s2.lat, s2.lon) * 1.2));
          fromStop.push(prevStopIdx);
          toStop.push(curStopIdx);
          depSec.push(prevDepSec);
          arrSec.push(arr);
          tripIdxArr.push(tMeta.tripIdx);
          routeIdxArr.push(tMeta.routeIdx);
          serviceIdxArr.push(tMeta.serviceIdx);
          modeArr.push(feed.modeCode);
          distanceMetersArr.push(dist);
          isFrequencyEstimateArr.push(freqTripSet.has(tRaw) ? 1 : 0);
        }
      }

      prevTripRaw = tRaw;
      prevSeq = seq;
      prevStopIdx = curStopIdx;
      prevDepSec = dep ?? arr ?? 0;
    });

    checkMemory(`finished ${feed.id}`);
  }

  // 6. Build bounded walk transfers (<= 350m): keep up to 3 nearest same-mode stops
  //    AND always keep at least the nearest opposite-mode stop (bus <-> metro).
  const transfers: WalkTransfer[] = [];
  for (let i = 0; i < stops.length; i++) {
    const a = stops[i]!;
    const sameMode: Array<{ j: number; dist: number }> = [];
    const oppMode: Array<{ j: number; dist: number }> = [];
    const aIsMetro = a.modes.includes('metro');

    for (let j = 0; j < stops.length; j++) {
      if (i === j) continue;
      const b = stops[j]!;
      if (Math.abs(a.lat - b.lat) > 0.004 || Math.abs(a.lon - b.lon) > 0.004) continue;
      const dist = Math.round(haversineMeters(a.lat, a.lon, b.lat, b.lon) * 1.2);
      if (dist <= 350) {
        const bIsMetro = b.modes.includes('metro');
        if (aIsMetro !== bIsMetro) {
          oppMode.push({ j, dist });
        } else {
          sameMode.push({ j, dist });
        }
      }
    }

    sameMode.sort((x, y) => x.dist - y.dist);
    oppMode.sort((x, y) => x.dist - y.dist);

    const chosen = [...oppMode.slice(0, 2), ...sameMode.slice(0, 3)];
    for (const n of chosen) {
      transfers.push({
        fromStop: i,
        toStop: n.j,
        distanceMeters: n.dist,
        walkSeconds: Math.max(10, Math.round(n.dist / 1.25)),
        bufferSeconds: 180,
      });
    }
  }

  checkMemory('built transfers');

  const bundle: SerializedTransitBundle = {
    manifest: {
      feedVersion: `bengaluru-pilot-${new Date().toISOString().slice(0, 10)}`,
      generatedAt: new Date().toISOString(),
      agencies,
      counts: {
        stops: stops.length,
        connections: fromStop.length,
        transfers: transfers.length,
        routes: routes.length,
        trips: trips.length,
        services: services.length,
      },
    },
    stops,
    connections: {
      fromStop,
      toStop,
      depSec,
      arrSec,
      tripIdx: tripIdxArr,
      routeIdx: routeIdxArr,
      serviceIdx: serviceIdxArr,
      mode: modeArr,
      distanceMeters: distanceMetersArr,
      isFrequencyEstimate: isFrequencyEstimateArr,
    },
    transfers,
    services,
    routes,
    trips,
    shapes: {},
  };

  fs.writeFileSync(OUT_FILE, JSON.stringify(bundle));
  checkMemory('wrote pilot bundle');

  return { outFile: OUT_FILE, bundle, peakRssMb };
}

// Run directly when executed as a script
const isMain = process.argv[1]?.endsWith('buildPilotBundle.ts');
if (isMain) {
  buildPilotBundle()
    .then(({ outFile, bundle, peakRssMb: peak }) => {
      console.log('Pilot bundle built:', outFile);
      console.log('Counts:', JSON.stringify(bundle.manifest.counts));
      console.log(`Peak RSS during conversion: ${peak.toFixed(1)} MB (limit ${HARD_MEM_MB} MB)`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
