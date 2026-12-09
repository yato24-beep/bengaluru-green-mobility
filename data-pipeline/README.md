# Data pipeline

Builds the two binary artifacts the API serves from:

| File | Contents | Producer |
| --- | --- | --- |
| `apps/api/data/graph.bin` | Road graph as typed arrays (CSR), edge geometry, per-edge exposure attributes | `build-graph.ts` |
| `apps/api/data/transit.bin` | Stops, patterns, frequency-band headways, hop geometry | `build-transit.ts` |

Both are written by `npm run data:graph`, `npm run data:transit`, and checked by
`npm run data:verify`. They run in GitHub Actions (`.github/workflows/data-build.yml`),
never on the API server. The Render build step downloads the published release
assets instead (`scripts/fetch-data.ts`).

## Requirements

- `osmium-tool` (clipping and GeoJSON export)
- `OSM_PBF_URL` — a Geofabrik extract. Default: Karnataka.
- `GTFS_BMTC_URL`, `GTFS_BMRCL_URL` — BMTC and BMRCL GTFS zips.

## Run

```bash
npm run build:shared          # the pipeline reads CLASS_INDEX from @zephyr/shared
npm run data:graph            # downloads, clips to model.config.json bbox, writes graph.bin
npm run data:transit          # GTFS -> transit.bin (needs graph.bin for stop snapping)
npm run data:verify           # fails on broken data
```

Set `OSM_SKIP_DOWNLOAD=1` to reuse `data-pipeline/work/bengaluru.osm.pbf`.

## Rules applied

- Clip to `service.bbox` plus buffer before parsing anything else.
- Walk access: footway, path, pedestrian, steps, cycleway, living_street, residential,
  service, unclassified, tertiary, secondary, primary; trunk only with a sidewalk or
  `foot=yes`; never motorway; never `foot=no` or private access.
- Car access: motorway, trunk, primary, secondary, tertiary (+links), unclassified,
  residential, living_street, service (not parking aisles/driveways/alleys, at most
  150 m). Excludes footways, paths, steps, cycleways, construction, and anything with
  `motor_vehicle=no`, `vehicle=no` or private access. Widths below
  `routing.carMinWidthM` are excluded; untagged single-lane residential lanes get the
  narrow-lane time penalty instead.
- One-way: `yes/true/1`, roundabouts forward only; `-1` reverse only. Pedestrians
  ignore one-way.
- Keep only the largest connected component per mode; the node and edge drop counts
  are logged.
- Every coefficient (speed defaults, width minimum, service maximum) comes from
  `apps/api/src/config/model.config.json`.

## Binary format

All integers and floats are little-endian, sections are 8-byte aligned, and the
runtime creates typed-array views over the file with no parsing.

`graph.bin` header (128 bytes): magic `CLRG`, u32 version, u32 nodeCount, u32
edgeCount, u32 geomCount, u32 nameBytesLen, then the byte offset of each section
(nodeXY, edgeFrom, edgeTo, edgeLen, edgeClass, edgeFlags, edgeSpeed, edgeDmajor,
edgeGreen, edgeName, geomOffsets, geomXY, nameOffsets, nameBytes), u32 buildDate,
u32 osmTimestamp, sha256[32].

`transit.bin` header (160 bytes): magic `CLRT`, version, stopCount, patternCount,
hopCount, bandCount, geomCount, nameBytesLen, section offsets (stopLonLat, stopNode,
stopFlags, stopName, patternMode, patternStopStart, patternStopIdx, patternHopStart,
patternHopIdx, patternHeadway, patternRouteName, patternHeadsign, patternFlags,
hopFrom, hopTo, hopLen, hopAttrs, hopGeomStart, geomLonLat, nameOffsets, nameBytes),
buildDate, gtfsTimestamp, sha256[32].

Coordinates are microdegrees (Int32). Edge and hop geometry is delta-encoded:
the first point is absolute, later points are deltas from the previous point.

## Known limitations

- Turn restrictions are not applied in v1; the builder does not read relations.
  Large junctions may therefore allow a turn that is legally forbidden.
- Bus patterns without a GTFS shape fall back to straight hops between stops.
- Metro underground/elevated is not derived from OSM rail tags yet; patterns default
  to at-grade/elevated factors.
- Landuse proximity (industrial, construction, quarry, bus depot) is rasterised for
  congestion context but is not stored per edge in v1.

These are stated on the Methodology page and in `docs/METHODOLOGY.md`.
