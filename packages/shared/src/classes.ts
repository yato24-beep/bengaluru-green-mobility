/**
 * Road class table shared by the offline data pipeline and the runtime engine.
 * The index in this array is what graph.bin stores per edge (Uint8).
 */
export const CLASS_NAMES = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
  'service',
  'pedestrian',
  'footway',
  'path',
  'cycleway',
  'steps',
  'rail',
] as const;

export type RoadClass = (typeof CLASS_NAMES)[number];

export const CLASS_INDEX: Record<string, number> = Object.fromEntries(
  CLASS_NAMES.map((name, index) => [name, index]),
);

export const CLASS_BY_INDEX: readonly string[] = CLASS_NAMES;

/** Edge flag bits. Kept in one place: the pipeline writes them, the engine reads them. */
export const EDGE_FLAG = {
  WALK: 1,
  CAR: 2,
  ONEWAY: 4,
  STEPS: 8,
  TUNNEL: 16,
  BRIDGE: 32,
  NARROW: 64,
  SIDEWALK: 128,
} as const;

/** Transit hop attribute bytes. */
export const HOP_ATTR = {
  NEAR_MAJOR: 0,
  GREEN: 1,
  D_MAJOR: 2,
  CLASS: 3,
} as const;

export const GRAPH_MAGIC = 'CLRG';
export const GRAPH_VERSION = 1;
export const GRAPH_HEADER_BYTES = 128;

export const TRANSIT_MAGIC = 'CLRT';
export const TRANSIT_VERSION = 1;
export const TRANSIT_HEADER_BYTES = 160;

export const TRANSIT_BANDS = ['early', 'am_peak', 'midday', 'pm_peak', 'evening', 'night'] as const;
export type TransitBand = (typeof TRANSIT_BANDS)[number];

/** Band boundaries in local hours (Asia/Kolkata). */
export const BAND_HOURS: Array<{ band: TransitBand; start: number; end: number }> = [
  { band: 'early', start: 5, end: 8 },
  { band: 'am_peak', start: 8, end: 11 },
  { band: 'midday', start: 11, end: 16 },
  { band: 'pm_peak', start: 16, end: 20 },
  { band: 'evening', start: 20, end: 23 },
  { band: 'night', start: 23, end: 5 },
];

export function bandIndexForHour(hour: number): number {
  for (let i = 0; i < BAND_HOURS.length; i += 1) {
    const { start, end } = BAND_HOURS[i]!;
    if (start < end ? hour >= start && hour < end : hour >= start || hour < end) return i;
  }
  return 2;
}
