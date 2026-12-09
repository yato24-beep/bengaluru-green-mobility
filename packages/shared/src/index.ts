import { z } from 'zod';

/**
 * Contract shared by the API and the web app. Shapes only: no data, no values.
 * Every endpoint validates with these schemas so both sides cannot drift.
 */

export const MODES = ['bus', 'metro', 'car'] as const;
export const ALL_MODES = ['walk', 'bus', 'metro', 'car'] as const;
export const ROUTE_KINDS = ['cleanest', 'fastest', 'balanced'] as const;
export const MODE_BITS = { bus: 1, metro: 2, car: 4 } as const;

export type Mode = (typeof ALL_MODES)[number];
export type TransitMode = (typeof MODES)[number];
export type RouteKind = (typeof ROUTE_KINDS)[number];

export const ERROR_CODES = [
  'OUT_OF_SERVICE_AREA',
  'NO_WALK_ACCESS',
  'NO_ROUTE_WITH_MODES',
  'CAR_NOT_ACCESSIBLE',
  'DATA_UNAVAILABLE',
  'RATE_LIMITED',
  'SERVER_WARMING',
  'BAD_REQUEST',
  'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const LatLonSchema = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  label: z.string().max(200).optional(),
});

export const RouteRequestSchema = z.object({
  origin: LatLonSchema,
  destination: LatLonSchema,
  modes: z.array(z.enum(MODES)).max(3).default([]),
  departAt: z.string().datetime({ offset: true }).optional(),
});
export type RouteRequest = z.infer<typeof RouteRequestSchema>;

export const GeometrySchema = z.object({
  type: z.literal('LineString'),
  coordinates: z.array(z.tuple([z.number(), z.number()])),
});

export const LegSchema = z.object({
  mode: z.enum(ALL_MODES),
  from: z.string(),
  to: z.string(),
  startAt: z.string(),
  endAt: z.string(),
  minutes: z.number().nonnegative(),
  distanceM: z.number().nonnegative(),
  avgPm25: z.number().nonnegative(),
  doseUg: z.number().nonnegative(),
  waitMinutes: z.number().nonnegative().optional(),
  routeName: z.string().optional(),
  headsign: z.string().optional(),
  stops: z.number().int().nonnegative().optional(),
  headwayMinutes: z.number().nonnegative().optional(),
  environment: z.string().optional(),
  geometry: GeometrySchema,
  segmentPm25: z.array(z.number().nonnegative()).optional(),
});
export type Leg = z.infer<typeof LegSchema>;

export const RouteSchema = z.object({
  id: z.string(),
  kinds: z.array(z.enum(ROUTE_KINDS)).min(1),
  family: z.enum(['walk', 'transit', 'car']),
  totalMinutes: z.number().nonnegative(),
  distanceM: z.number().nonnegative(),
  totalDoseUg: z.number().nonnegative(),
  avgPm25: z.number().nonnegative(),
  aqiBand: z.string(),
  comparison: z.object({
    exposureChangePctVsFastest: z.number(),
    extraMinutesVsFastest: z.number(),
  }),
  legs: z.array(LegSchema),
  why: z.array(z.string()),
  routeNames: z.array(z.string()),
});
export type Route = z.infer<typeof RouteSchema>;

export const ConfidenceSchema = z.object({
  stationCoverage: z.number().min(0).max(1),
  level: z.enum(['high', 'medium', 'low']),
  notes: z.array(z.string()),
});

export const RouteResponseSchema = z.object({
  routes: z.array(RouteSchema),
  confidence: ConfidenceSchema,
  dataAsOf: z.string(),
  sourceMode: z.enum(['stations', 'regional', 'mixed']),
  fastestMinutes: z.number().nonnegative().optional(),
});
export type RouteResponse = z.infer<typeof RouteResponseSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    hint: z.string().optional(),
    retryable: z.boolean().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export const UpstreamSchema = z.object({
  name: z.string(),
  status: z.enum(['ok', 'degraded', 'down', 'disabled', 'unconfigured']),
  updatedAt: z.string().nullable(),
  detail: z.string().optional(),
});

export const ParamMetaSchema = z.object({
  key: z.string(),
  value: z.union([z.number(), z.array(z.number()), z.record(z.string(), z.number())]),
  unit: z.string(),
  sourceUrl: z.string(),
  status: z.enum(['measured', 'literature', 'assumption']),
  note: z.string().optional(),
  group: z.string(),
});
export type ParamMeta = z.infer<typeof ParamMetaSchema>;

export const MetaSchema = z.object({
  modelVersion: z.string(),
  dataBuild: z.object({
    osm: z.string().nullable(),
    gtfs: z.string().nullable(),
    builtAt: z.string().nullable(),
  }),
  stationCount: z.number().int().nonnegative(),
  upstream: z.array(UpstreamSchema),
  attributions: z.array(z.object({ name: z.string(), url: z.string(), license: z.string() })),
  service: z.object({
    name: z.string(),
    bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
    center: z.tuple([z.number(), z.number()]),
  }),
  validation: z
    .object({ mae: z.number(), rmse: z.number(), bias: z.number(), nStations: z.number() })
    .nullable(),
  params: z.array(ParamMetaSchema),
  modes: z.array(
    z.object({
      id: z.enum(ALL_MODES),
      label: z.string(),
      color: z.object({ light: z.string(), dark: z.string() }),
      dash: z.boolean(),
      locked: z.boolean(),
      description: z.string(),
    }),
  ),
});
export type Meta = z.infer<typeof MetaSchema>;

export const GeocodeResultSchema = z.object({
  label: z.string(),
  /** Area / road context for a two-line result row; never part of the label. */
  secondary: z.string().max(200).optional(),
  lat: z.number(),
  lon: z.number(),
  kind: z.string().optional(),
});
export type GeocodeResult = z.infer<typeof GeocodeResultSchema>;
export const GeocodeResponseSchema = z.array(GeocodeResultSchema);

export const StationFeatureCollectionSchema = z.object({
  type: z.literal('FeatureCollection'),
  features: z.array(
    z.object({
      type: z.literal('Feature'),
      geometry: z.object({ type: z.literal('Point'), coordinates: z.tuple([z.number(), z.number()]) }),
      properties: z.object({
        id: z.string(),
        name: z.string(),
        source: z.string(),
        pollutant: z.string(),
        value: z.number(),
        unit: z.string(),
        observedAt: z.string(),
        aqi: z.number().nullable(),
        band: z.string().nullable(),
      }),
    }),
  ),
  generatedAt: z.string(),
});
export type StationFeatureCollection = z.infer<typeof StationFeatureCollectionSchema>;

export const AirFieldSchema = z.object({
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  width: z.number().int(),
  height: z.number().int(),
  cellM: z.number(),
  pm25: z.array(z.number()),
  confidence: z.array(z.number()),
  generatedAt: z.string(),
});
export type AirField = z.infer<typeof AirFieldSchema>;

export const AdminLoginSchema = z.object({
  username: z.string().min(1).max(80),
  password: z.string().min(1).max(200),
});
export const AdminTokenSchema = z.object({
  token: z.string(),
  expiresAt: z.string(),
  username: z.string(),
});
export type AdminToken = z.infer<typeof AdminTokenSchema>;

const DateRangeQuery = {
  from: z.string().optional(),
  to: z.string().optional(),
  band: z.string().optional(),
  mode: z.enum(ALL_MODES).optional(),
};

export const AdminSummarySchema = z.object({
  range: z.object({ from: z.string(), to: z.string() }),
  journeys: z.number().int(),
  simulatedShare: z.number(),
  medianExposureReductionPct: z.number(),
  medianMinutes: z.number(),
  modeShares: z.array(z.object({ mode: z.string(), share: z.number(), count: z.number().int() })),
  noCleanTransitShare: z.number(),
  errorRate: z.number(),
  statusCounts: z.array(z.object({ status: z.string(), count: z.number().int() })),
  validation: z
    .object({ mae: z.number(), rmse: z.number(), bias: z.number(), nStations: z.number() })
    .nullable(),
  stations: z.number().int(),
  upstream: z.array(UpstreamSchema),
  dataAsOf: z.string(),
});
export type AdminSummary = z.infer<typeof AdminSummarySchema>;

export const HotspotSchema = z.object({
  cell: z.string(),
  /** Readable neighbourhood for the cell centroid; null when the gazetteer has no match. */
  area: z.string().nullable().optional(),
  lat: z.number(),
  lon: z.number(),
  journeys: z.number().int(),
  avgPm25: z.number(),
  burden: z.number(),
  band: z.string(),
  modes: z.array(z.object({ mode: z.string(), count: z.number().int() })),
  topRoadClasses: z.array(z.string()),
});
export const HotspotsResponseSchema = z.object({
  cells: z.array(HotspotSchema),
  k: z.number().int(),
  suppressedCells: z.number().int(),
});
export type HotspotsResponse = z.infer<typeof HotspotsResponseSchema>;

export const GapSchema = z.object({
  cell: z.string(),
  area: z.string().nullable().optional(),
  lat: z.number(),
  lon: z.number(),
  journeys: z.number().int(),
  failedJourneys: z.number().int(),
  carOnlyJourneys: z.number().int(),
  nearestBusM: z.number().nullable(),
  nearestMetroM: z.number().nullable(),
  busHeadwayMin: z.number().nullable(),
  metroHeadwayMin: z.number().nullable(),
  intervention: z.enum(['new_route', 'higher_frequency', 'first_last_mile', 'service_coverage']),
  reason: z.string(),
});
export const GapsResponseSchema = z.object({
  gaps: z.array(GapSchema),
  k: z.number().int(),
});
export type GapsResponse = z.infer<typeof GapsResponseSchema>;

export const PatternsResponseSchema = z.object({
  bands: z.array(
    z.object({
      band: z.string(),
      hourStart: z.number(),
      hourEnd: z.number(),
      journeys: z.number().int(),
      avgPm25: z.number(),
      avgMinutes: z.number(),
    }),
  ),
  weekdays: z.array(z.object({ weekday: z.number(), journeys: z.number().int(), avgPm25: z.number() })),
});
export type PatternsResponse = z.infer<typeof PatternsResponseSchema>;

export const EvidenceSchema = z.object({
  cell: z.string(),
  area: z.string().nullable().optional(),
  /** Bumped when the scoring rules change, so stale cached cards are rebuilt. */
  version: z.number().optional(),
  lat: z.number(),
  lon: z.number(),
  keys: z.array(z.object({ key: z.string(), label: z.string(), value: z.union([z.string(), z.number()]), unit: z.string().optional() })),
  scored: z.array(z.object({ key: z.string(), label: z.string(), score: z.number(), reason: z.string() })),
  /** Data limitations (monitor distance, sample size). Never presented as a cause. */
  caveats: z.array(z.string()).default([]),
  band: z.string(),
  timeBand: z.string(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export const InsightSchema = z.object({
  cell: z.string(),
  area: z.string().nullable().optional(),
  created: z.string(),
  model: z.string(),
  status: z.enum(['ok', 'fallback']),
  summary: z.string(),
  /** Empty when the evidence does not support naming any cause. */
  contributors: z.array(z.object({ label: z.string(), evidenceKeys: z.array(z.string()) })),
  caveats: z.array(z.string()).default([]),
  suggestions: z.array(z.string()),
  evidence: EvidenceSchema,
  disclaimer: z.string(),
});
export type Insight = z.infer<typeof InsightSchema>;

export const InsightsResponseSchema = z.object({
  insights: z.array(InsightSchema),
  generated: z.boolean(),
  llmBudgetLeft: z.number().int(),
});
export type InsightsResponse = z.infer<typeof InsightsResponseSchema>;

export const SystemSchema = z.object({
  uptimeSeconds: z.number(),
  version: z.string(),
  modelVersion: z.string(),
  node: z.string(),
  rssMb: z.number(),
  graphLoaded: z.boolean(),
  dataBuild: z.object({ osm: z.string().nullable(), gtfs: z.string().nullable() }),
  upstream: z.array(UpstreamSchema),
  cache: z.object({ hitRate: z.number(), entries: z.number().int() }),
  latency: z.object({ p50: z.number(), p95: z.number(), samples: z.number().int() }),
  llmCallsToday: z.number().int(),
  journeysRecorded: z.number().int(),
});
export type SystemInfo = z.infer<typeof SystemSchema>;

export const MonitoringGapSchema = z.object({
  cell: z.string(),
  area: z.string().nullable().optional(),
  lat: z.number(),
  lon: z.number(),
  journeys: z.number().int(),
  stationCoverage: z.number(),
  nearestStationM: z.number().nullable(),
  suggestedLat: z.number(),
  suggestedLon: z.number(),
  priority: z.number(),
});
export const MonitoringGapsResponseSchema = z.object({
  gaps: z.array(MonitoringGapSchema),
  stationCount: z.number().int(),
});
export type MonitoringGapsResponse = z.infer<typeof MonitoringGapsResponseSchema>;

export const ExportQuerySchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  format: z.enum(['csv', 'geojson']).default('csv'),
});

export * from './classes.js';

export type Upstream = z.infer<typeof UpstreamSchema>;
export type Confidence = z.infer<typeof ConfidenceSchema>;
export type StationFeature = StationFeatureCollection['features'][number];
export type HotspotCell = HotspotsResponse['cells'][number];

export const RouteQuerySchema = z.object({}).passthrough();

export const AdminQuerySchema = z.object(DateRangeQuery);
export type AdminQuery = z.infer<typeof AdminQuerySchema>;
