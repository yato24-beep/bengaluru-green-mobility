import { model } from '../config/model.js';
import { env } from '../config/env.js';
import type { Upstream } from '@zephyr/shared';
import { AirGrid, type CamsSample, type StationReading } from '../engine/grid.js';
import type { MetContext } from '../engine/exposure.js';
import type { RoadGraph } from '../engine/graph.js';
import { fetchOpenAqStations } from '../ingest/openaq.js';
import { fetchCpcbStations } from '../ingest/cpcb.js';
import { fetchXkdrStations } from '../ingest/xkdr.js';
import { fetchCamsLattice, fetchWeather } from '../ingest/openmeteo.js';
import { fetchCamsForecast, type ForecastPoint } from '../ingest/forecast.js';
import { fetchCongestion } from '../ingest/traffic.js';
import { FlatlineDetector, qualityControl } from '../ingest/normalize.js';
import { singleFlight } from '../util/cache.js';
import { logger } from '../util/logger.js';
import { breakerStates } from '../util/breaker.js';

interface UpstreamState {
  status: Upstream['status'];
  updatedAt: number | null;
  detail?: string;
}

const DEFAULT_MET: MetContext = { windMs: 1.5, rainMm: 0, humidityPct: 60 };

/**
 * Owns every live input: station readings, weather, regional background and
 * traffic. Refresh is lazy, single-flighted and cache-honest: on failure the last
 * good field is kept only while it is inside the staleness window, and the
 * response is labelled "regional" or "degraded" rather than inventing values.
 */
export class AirService {
  grid: AirGrid | null = null;
  stations: StationReading[] = [];
  cams: CamsSample[] | null = null;
  met: MetContext = DEFAULT_MET;
  weatherAt: number | null = null;
  forecast: ForecastPoint[] = [];
  congestion: Record<string, number> | null = null;
  lastRefresh = 0;
  sourceMode: AirGrid['sourceMode'] | null = null;

  private readonly upstream = new Map<string, UpstreamState>();
  private readonly flatline = new FlatlineDetector();
  private refreshing = false;
  private graphProvider: () => RoadGraph | null = () => null;

  attachGraph(provider: () => RoadGraph | null): void {
    this.graphProvider = provider;
  }

  private mark(name: string, status: Upstream['status'], detail?: string): void {
    const existing = this.upstream.get(name);
    this.upstream.set(name, {
      status,
      updatedAt: status === 'ok' ? Date.now() : (existing?.updatedAt ?? null),
      detail,
    });
  }

  async ensureFresh(force = false): Promise<void> {
    const ttl = model.ingest.openAqTtlS.value * 1000;
    const stale = Date.now() - this.lastRefresh > ttl;
    if (!force && !stale && this.grid) return;
    await singleFlight('air:refresh', async () => {
      if (this.refreshing) return;
      this.refreshing = true;
      try {
        await this.refresh();
      } finally {
        this.refreshing = false;
      }
    });
  }

  async refresh(): Promise<void> {
    const started = Date.now();
    // Station sources, most authoritative first. Every one is optional; the
    // upstream list in /api/meta reports which of them actually answered.
    const sources = [
      { name: 'openaq', configured: Boolean(env.OPENAQ_API_KEY), run: fetchOpenAqStations },
      { name: 'cpcb', configured: Boolean(env.DATAGOVIN_API_KEY), run: fetchCpcbStations },
      {
        name: 'cpcb-xkdr',
        configured: Boolean(env.XKDR_API_KEY),
        run: fetchXkdrStations,
      },
    ];
    const results = await Promise.allSettled(sources.map((source) => source.run()));
    const collected: StationReading[] = [];

    results.forEach((result, index) => {
      const source = sources[index]!;
      if (!source.configured) {
        this.mark(source.name, 'unconfigured', 'API key not set');
        return;
      }
      if (result.status === 'fulfilled') {
        collected.push(...result.value);
        this.mark(
          source.name,
          result.value.length > 0 ? 'ok' : 'degraded',
          `${result.value.length} readings`,
        );
      } else {
        this.mark(
          source.name,
          'down',
          result.reason instanceof Error ? result.reason.message : 'failed',
        );
      }
    });

    const filtered = this.flatline.filter(collected);
    const { readings } = qualityControl(filtered);
    this.stations = readings;

    const [camsResult, weatherResult, forecastResult] = await Promise.allSettled([
      fetchCamsLattice(),
      fetchWeather(model.service.center[0], model.service.center[1]),
      fetchCamsForecast(),
    ]);

    if (camsResult.status === 'fulfilled') {
      this.cams = camsResult.value;
      this.mark('open-meteo-air', 'ok', `${camsResult.value.length} lattice points`);
    } else {
      this.mark(
        'open-meteo-air',
        this.cams ? 'degraded' : 'down',
        camsResult.reason instanceof Error ? camsResult.reason.message : 'failed',
      );
    }

    if (weatherResult.status === 'fulfilled') {
      this.met = weatherResult.value.met;
      this.weatherAt = Date.now();
      this.mark('open-meteo', 'ok', 'current conditions');
    } else {
      this.mark(
        'open-meteo',
        'down',
        weatherResult.reason instanceof Error ? weatherResult.reason.message : 'failed',
      );
    }

    if (forecastResult.status === 'fulfilled') this.forecast = forecastResult.value;

    this.congestion = await fetchCongestion(this.graphProvider());
    this.mark(
      'tomtom',
      env.TOMTOM_API_KEY ? (this.congestion ? 'ok' : 'degraded') : 'unconfigured',
      env.TOMTOM_API_KEY ? undefined : 'Live congestion sampling disabled',
    );

    try {
      const grid = AirGrid.build(readings, this.cams, Date.now(), this.weatherAt);
      this.grid = grid;
      this.sourceMode = grid.sourceMode;
      this.lastRefresh = Date.now();
      logger.info(
        {
          stations: readings.length,
          sourceMode: grid.sourceMode,
          ms: Date.now() - started,
          cellM: grid.cellM,
        },
        'air field rebuilt',
      );
    } catch (error) {
      const ageHours = this.lastRefresh ? (Date.now() - this.lastRefresh) / 3600_000 : Infinity;
      const stillFresh = this.grid !== null && ageHours <= model.field.staleHours.value;
      logger.warn(
        {
          error: error instanceof Error ? error.message : error,
          keptStaleGrid: stillFresh,
          ageHours: Math.round(ageHours * 10) / 10,
        },
        'air field rebuild failed',
      );
      if (!stillFresh) {
        this.grid = null;
        this.sourceMode = null;
      }
      this.mark('air-field', 'down', 'No usable readings within the staleness window');
    }
  }

  /** Field to use for a departure: current, or scaled by the CAMS hourly forecast. */
  fieldFor(departAt: Date): AirGrid | null {
    if (!this.grid) return null;
    const deltaHours = (departAt.getTime() - Date.now()) / 3600_000;
    if (deltaHours < 1 || this.forecast.length === 0) return this.grid;
    const target = departAt.getTime();
    let nearest: ForecastPoint | null = null;
    for (const point of this.forecast) {
      if (!nearest || Math.abs(point.time - target) < Math.abs(nearest.time - target)) nearest = point;
    }
    if (!nearest) return this.grid;
    const currentPoint =
      this.forecast.find((point) => Math.abs(point.time - Date.now()) < 90 * 60_000) ?? this.forecast[0]!;
    if (!currentPoint || currentPoint.pm25 <= 0) return this.grid;
    const factor = Math.min(2.5, Math.max(0.4, nearest.pm25 / currentPoint.pm25));
    if (Math.abs(factor - 1) < 0.05) return this.grid;
    return scaleGrid(this.grid, factor);
  }

  metFor(): MetContext {
    return { ...this.met, congestion: this.congestion };
  }

  updatedAtIso(): string {
    return this.grid ? new Date(this.grid.generatedAt).toISOString() : new Date().toISOString();
  }

  stationCount(): number {
    return this.stations.length;
  }

  upstreamStatuses(): Upstream[] {
    const extra = breakerStates().map((breaker) => ({
      name: `breaker:${breaker.source}`,
      status: breaker.state === 'closed' ? ('ok' as const) : ('degraded' as const),
      updatedAt: null,
      detail: breaker.error ?? breaker.state,
    }));
    return [
      ...Array.from(this.upstream.entries()).map(([name, state]) => ({
        name,
        status: state.status,
        updatedAt: state.updatedAt ? new Date(state.updatedAt).toISOString() : null,
        detail: state.detail,
      })),
      ...extra,
    ];
  }
}

function scaleGrid(grid: AirGrid, factor: number): AirGrid {
  // Shallow copy with a rescaled field: the grid is immutable, so this keeps the
  // original intact for concurrent requests.
  const clone = Object.create(AirGrid.prototype) as AirGrid;
  Object.assign(clone, grid, {
    pm25: grid.pm25.map((value) => Math.min(model.field.cMax.value, value * factor)),
  });
  return clone;
}

export const airService = new AirService();
