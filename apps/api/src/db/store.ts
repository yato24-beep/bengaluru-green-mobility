import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { env } from '../config/env.js';
import { model } from '../config/model.js';
import { logger } from '../util/logger.js';
import type { Evidence, Insight } from '@zephyr/shared';

export interface TripEventRow {
  ts: string;
  origin_cell: string;
  dest_cell: string;
  modes_selected: number;
  modes_used: number;
  family: string;
  depart_band: string;
  minutes: number | null;
  dose_ug: number | null;
  baseline_minutes: number | null;
  baseline_dose_ug: number | null;
  avg_pm25: number | null;
  station_coverage: number | null;
  status: string;
  model_version: string;
  simulated: boolean;
}

export interface EventFilter {
  from?: string;
  to?: string;
  band?: string;
  mode?: string;
  limit?: number;
}

export interface ValidationRow {
  ts: string;
  n_stations: number;
  mae: number;
  rmse: number;
  bias: number;
}

export interface InsightRow {
  cell: string;
  created_at: string;
  evidence: Evidence;
  body: Omit<Insight, 'cell' | 'created' | 'evidence'>;
  model: string;
  status: string;
}

export interface Store {
  readonly kind: 'postgres' | 'memory';
  init(): Promise<void>;
  insertEvents(rows: TripEventRow[]): Promise<void>;
  getEvents(filter: EventFilter): Promise<TripEventRow[]>;
  countEvents(filter: EventFilter): Promise<number>;
  hasSimulated(): Promise<boolean>;
  clearSimulated(): Promise<number>;
  pruneRaw(): Promise<number>;
  addValidation(row: Omit<ValidationRow, 'ts'>): Promise<void>;
  latestValidation(): Promise<ValidationRow | null>;
  saveUpstream(rows: Array<{ name: string; ok: boolean; detail?: string }>): Promise<void>;
  saveInsights(rows: InsightRow[]): Promise<void>;
  getInsights(cells: string[]): Promise<InsightRow[]>;
  countEventsToday(): Promise<number>;
  close(): Promise<void>;
}

function matchesMode(row: TripEventRow, mode?: string): boolean {
  if (!mode) return true;
  if (mode === 'walk') return row.modes_used === 0 || row.family === 'walk';
  const bits: Record<string, number> = { bus: 1, metro: 2, car: 4 };
  const bit = bits[mode];
  return bit === undefined ? true : (row.modes_used & bit) !== 0;
}

function inRange(row: TripEventRow, filter: EventFilter): boolean {
  if (filter.from && row.ts < filter.from) return false;
  if (filter.to && row.ts > filter.to) return false;
  if (filter.band && row.depart_band !== filter.band) return false;
  return matchesMode(row, filter.mode);
}

class MemoryStore implements Store {
  readonly kind = 'memory' as const;
  private events: TripEventRow[] = [];
  private validations: ValidationRow[] = [];
  private insights: InsightRow[] = [];
  private upstream = new Map<string, { name: string; ok: boolean; detail?: string; checkedAt: string }>();

  async init(): Promise<void> {
    logger.warn('DATABASE_URL is not set: using the in-memory store (development only)');
  }

  async insertEvents(rows: TripEventRow[]): Promise<void> {
    this.events.push(...rows);
    if (this.events.length > 250_000) this.events.splice(0, this.events.length - 250_000);
  }

  async getEvents(filter: EventFilter): Promise<TripEventRow[]> {
    const rows = this.events.filter((row) => inRange(row, filter));
    const limit = filter.limit ?? 100_000;
    return rows.slice(-limit);
  }

  async countEvents(filter: EventFilter): Promise<number> {
    return this.events.filter((row) => inRange(row, filter)).length;
  }

  async hasSimulated(): Promise<boolean> {
    return this.events.some((row) => row.simulated);
  }

  async clearSimulated(): Promise<number> {
    const before = this.events.length;
    this.events = this.events.filter((row) => !row.simulated);
    return before - this.events.length;
  }

  async pruneRaw(): Promise<number> {
    const cutoff = new Date(Date.now() - model.privacy.rawRetentionDays.value * 86_400_000).toISOString();
    const before = this.events.length;
    this.events = this.events.filter((row) => row.simulated || row.ts >= cutoff);
    return before - this.events.length;
  }

  async addValidation(row: Omit<ValidationRow, 'ts'>): Promise<void> {
    this.validations.push({ ...row, ts: new Date().toISOString() });
  }

  async latestValidation(): Promise<ValidationRow | null> {
    return this.validations[this.validations.length - 1] ?? null;
  }

  async saveUpstream(rows: Array<{ name: string; ok: boolean; detail?: string }>): Promise<void> {
    for (const row of rows) {
      this.upstream.set(row.name, { ...row, checkedAt: new Date().toISOString() });
    }
  }

  async saveInsights(rows: InsightRow[]): Promise<void> {
    this.insights.push(...rows);
    if (this.insights.length > 5000) this.insights.splice(0, this.insights.length - 5000);
  }

  async getInsights(cells: string[]): Promise<InsightRow[]> {
    if (cells.length === 0) return this.insights.slice(-20);
    const set = new Set(cells);
    const seen = new Set<string>();
    const out: InsightRow[] = [];
    for (let i = this.insights.length - 1; i >= 0; i -= 1) {
      const row = this.insights[i]!;
      if (!set.has(row.cell) || seen.has(row.cell)) continue;
      seen.add(row.cell);
      out.push(row);
    }
    return out;
  }

  async countEventsToday(): Promise<number> {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return this.events.filter((row) => row.ts >= start.toISOString()).length;
  }

  async close(): Promise<void> {
    this.events = [];
  }
}

class PgStore implements Store {
  readonly kind = 'postgres' as const;
  private pool: pg.Pool;

  constructor(private readonly connectionString: string) {
    this.pool = new pg.Pool({
      connectionString,
      max: 3,
      idleTimeoutMillis: 30_000,
      // A saturated pool used to leave request-path reads waiting indefinitely.
      connectionTimeoutMillis: 5_000,
      statement_timeout: 10_000,
      query_timeout: 10_000,
    });
    this.pool.on('error', (error) => logger.error({ error: error.message }, 'postgres pool error'));
  }

  async init(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [918_273_645]);
      const here = dirname(fileURLToPath(import.meta.url));
      const candidates = [
        resolve(here, 'migrations/001_init.sql'),
        resolve(here, '../src/db/migrations/001_init.sql'),
        resolve(process.cwd(), 'apps/api/src/db/migrations/001_init.sql'),
        resolve(process.cwd(), 'src/db/migrations/001_init.sql'),
      ];
      const file = candidates.find((candidate) => {
        try {
          readFileSync(candidate);
          return true;
        } catch {
          return false;
        }
      });
      if (!file) throw new Error('Migration file 001_init.sql not found');
      await client.query(readFileSync(file, 'utf8'));
      logger.info({ db: 'postgres' }, 'migrations applied');
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [918_273_645]).catch(() => undefined);
      client.release();
    }
  }

  async insertEvents(rows: TripEventRow[]): Promise<void> {
    if (rows.length === 0) return;
    const chunkSize = 200;
    for (let offset = 0; offset < rows.length; offset += chunkSize) {
      const chunk = rows.slice(offset, offset + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      chunk.forEach((row, index) => {
        const base = index * 16;
        placeholders.push(
          `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12},$${base + 13},$${base + 14},$${base + 15},$${base + 16})`,
        );
        values.push(
          row.ts,
          row.origin_cell,
          row.dest_cell,
          row.modes_selected,
          row.modes_used,
          row.family,
          row.depart_band,
          row.minutes,
          row.dose_ug,
          row.baseline_minutes,
          row.baseline_dose_ug,
          row.avg_pm25,
          row.station_coverage,
          row.status,
          row.model_version,
          row.simulated,
        );
      });
      await this.pool.query(
        `INSERT INTO trip_events
          (ts, origin_cell, dest_cell, modes_selected, modes_used, family, depart_band,
           minutes, dose_ug, baseline_minutes, baseline_dose_ug, avg_pm25, station_coverage, status, model_version, simulated)
         VALUES ${placeholders.join(',')}`,
        values,
      );
    }
  }

  async getEvents(filter: EventFilter): Promise<TripEventRow[]> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (filter.from) {
      values.push(filter.from);
      conditions.push(`ts >= $${values.length}`);
    }
    if (filter.to) {
      values.push(filter.to);
      conditions.push(`ts <= $${values.length}`);
    }
    if (filter.band) {
      values.push(filter.band);
      conditions.push(`depart_band = $${values.length}`);
    }
    if (filter.mode === 'walk') {
      conditions.push(`(modes_used = 0 OR family = 'walk')`);
    } else if (filter.mode) {
      const bits: Record<string, number> = { bus: 1, metro: 2, car: 4 };
      const bit = bits[filter.mode] ?? 0;
      values.push(bit);
      conditions.push(`(modes_used & $${values.length}) <> 0`);
    }
    values.push(filter.limit ?? 50_000);
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const result = await this.pool.query<TripEventRow>(
      `SELECT ts, origin_cell, dest_cell, modes_selected, modes_used, family, depart_band, minutes,
              dose_ug, baseline_minutes, baseline_dose_ug, avg_pm25, station_coverage, status, simulated
         FROM trip_events ${where}
        ORDER BY ts DESC LIMIT $${values.length}`,
      values,
    );
    return result.rows.map((row) => ({
      ...row,
      ts: new Date(row.ts).toISOString(),
      minutes: row.minutes === null ? null : Number(row.minutes),
      dose_ug: row.dose_ug === null ? null : Number(row.dose_ug),
      baseline_minutes: row.baseline_minutes === null ? null : Number(row.baseline_minutes),
      baseline_dose_ug: row.baseline_dose_ug === null ? null : Number(row.baseline_dose_ug),
      avg_pm25: row.avg_pm25 === null ? null : Number(row.avg_pm25),
      station_coverage: row.station_coverage === null ? null : Number(row.station_coverage),
    }));
  }

  async countEvents(filter: EventFilter): Promise<number> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (filter.from) {
      values.push(filter.from);
      conditions.push(`ts >= $${values.length}`);
    }
    if (filter.to) {
      values.push(filter.to);
      conditions.push(`ts <= $${values.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const result = await this.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM trip_events ${where}`,
      values,
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async hasSimulated(): Promise<boolean> {
    const result = await this.pool.query('SELECT 1 FROM trip_events WHERE simulated LIMIT 1');
    return (result.rowCount ?? 0) > 0;
  }

  async clearSimulated(): Promise<number> {
    const result = await this.pool.query('DELETE FROM trip_events WHERE simulated');
    return result.rowCount ?? 0;
  }

  async pruneRaw(): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM trip_events WHERE simulated = false AND ts < now() - ($1 || ' days')::interval`,
      [String(model.privacy.rawRetentionDays.value)],
    );
    return result.rowCount ?? 0;
  }

  async addValidation(row: Omit<ValidationRow, 'ts'>): Promise<void> {
    await this.pool.query('INSERT INTO model_validation (n_stations, mae, rmse, bias) VALUES ($1,$2,$3,$4)', [
      row.n_stations,
      row.mae,
      row.rmse,
      row.bias,
    ]);
  }

  async latestValidation(): Promise<ValidationRow | null> {
    const result = await this.pool.query<ValidationRow>(
      'SELECT ts, n_stations, mae, rmse, bias FROM model_validation ORDER BY ts DESC LIMIT 1',
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      ts: new Date(row.ts).toISOString(),
      n_stations: Number(row.n_stations),
      mae: Number(row.mae),
      rmse: Number(row.rmse),
      bias: Number(row.bias),
    };
  }

  async saveUpstream(rows: Array<{ name: string; ok: boolean; detail?: string }>): Promise<void> {
    for (const row of rows) {
      await this.pool.query(
        `INSERT INTO upstream_status (name, ok, checked_at, detail) VALUES ($1,$2,now(),$3)
         ON CONFLICT (name) DO UPDATE SET ok = excluded.ok, checked_at = now(), detail = excluded.detail`,
        [row.name, row.ok, row.detail ?? null],
      );
    }
  }

  async saveInsights(rows: InsightRow[]): Promise<void> {
    for (const row of rows) {
      await this.pool.query(
        'INSERT INTO insights (created_at, cell, evidence, body, model, status) VALUES ($1,$2,$3,$4,$5,$6)',
        [row.created_at, row.cell, JSON.stringify(row.evidence), JSON.stringify(row.body), row.model, row.status],
      );
    }
  }

  async getInsights(cells: string[]): Promise<InsightRow[]> {
    const result = await this.pool.query<InsightRow>(
      cells.length > 0
        ? `SELECT DISTINCT ON (cell) cell, created_at, evidence, body, model, status
             FROM insights WHERE cell = ANY($1)
            ORDER BY cell, created_at DESC`
        : 'SELECT cell, created_at, evidence, body, model, status FROM insights ORDER BY created_at DESC LIMIT 20',
      cells.length > 0 ? [cells] : [],
    );
    return result.rows.map((row) => ({ ...row, created_at: new Date(row.created_at).toISOString() }));
  }

  async countEventsToday(): Promise<number> {
    const result = await this.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM trip_events WHERE ts >= date_trunc('day', now())",
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

let store: Store | null = null;

export function getStore(): Store {
  if (!store) {
    store = env.DATABASE_URL ? new PgStore(env.DATABASE_URL) : new MemoryStore();
  }
  return store;
}

export async function initStore(connectionString?: string): Promise<Store> {
  const url = connectionString ?? env.DATABASE_URL;
  if (url) {
    store = new PgStore(url);
  }
  const instance = getStore();
  try {
    await instance.init();
    return instance;
  } catch (error) {
    if (instance.kind === 'postgres') {
      logger.warn(
        { error: error instanceof Error ? error.message : error },
        'Postgres unavailable: falling back to in-memory store',
      );
      store = new MemoryStore();
      await store.init();
      return store;
    }
    throw error;
  }
}
