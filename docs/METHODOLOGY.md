# Methodology

Zephyr optimises **PM2.5 concentration (linear)**, not AQI (non-linear). AQI is used only for display.
Road-level values are estimated exposure, never measured street-level AQI.

Every coefficient lives in `apps/api/src/config/model.config.json` with a unit, a source URL and a
status (`measured`, `literature`, `assumption`). The Methodology page renders this file live.

## 1. Background field

```
C_idw(x)  = Σ(w_i · c_i) / Σ(w_i),     w_i = 1 / d_i^p      (stations within R)
w_s(x)    = exp(-d_min(x) / d0)                             (d_min = nearest station)
C_bg(x,t) = w_s · C_idw(x) + (1 - w_s) · C_cams(x,t)
conf(x)   = w_s
```

The field is evaluated on a regular grid (`field.gridM`, 250 m) into one `Float32Array`; edge lookups
use bilinear interpolation at the edge midpoint. Confidence is shown to the user as station coverage and
drives the confidence level.

Station readings are quality controlled before the field is built: unit conversion to µg/m³, drop null /
negative / above `field.cMax`, drop older than `field.staleHours`, flatline detection across refreshes,
and duplicate merge within `ingest.stationDuplicateM` (fresher wins).

## 2. Segment concentration

```
C_e(t) = clamp(C_bg(mid_e,t) · F_road · F_near · F_green · F_traffic · F_met, cMin, cMax)

F_road    per OSM class factor (arterial highest, residential lower, paths lowest)
F_near    1 + a · exp(-d_major / lambda)      walking and waiting only
F_green   1 - b · green_share
F_traffic live TomTom congestion index, else the hour-of-week profile for the class
F_met     exp(-wind / windScale) · (1 - rain · washout) · (1 + humidityBeta · (rh-50)/100)
```

Every leg reports the distance-weighted mean of the concentrations actually integrated over its
edges (`F_road · F_near · F_green · F_traffic · F_met` applied per edge), and `segmentPm25` carries
those per-edge values for the UI strip. The leg value is **not** a re-average of the 250 m background
field: that would present a coarse regional blend as if it were street-level. The background field is
only the first term of the product. On a measured Bengaluru trip the per-edge values inside one car
leg span about 15.7–22 µg/m³ around a leg mean of 19, so the multipliers do differentiate rather than
collapsing every edge to one number.

## 3. Mode factors and dose

```
Dose_leg = C_e(t) · IR_mode · I_mode · Δt_hours        (µg inhaled)
Total    = Σ legs, including waiting
```

- `IR_mode`: inhalation rate (walking > standing/waiting > seated).
- `I_mode`: in-vehicle/outdoor ratio — metro underground vs elevated vs at-grade, bus AC vs non-AC, car
  with AC, open street stop = 1.0, enclosed platform lower.
- Waiting is dosed at the stop with the waiting inhalation rate and the stop's environment factor.

Walking has the highest inhalation rate but the open-air factor is 1.0; metro and AC buses score low per
minute. That is why the access walk matters, and why a slightly longer route can carry less pollution.

## 4. AQI display

India NAQI PM2.5 breakpoints (µg/m³) `0, 30, 60, 90, 120, 250, 380` map by linear interpolation to
`0, 50, 100, 200, 300, 400, 500`, labelled Good … Severe. Values above the top breakpoint are capped at
500. The table lives in config with a CPCB source URL.

## 5. Routing objectives

- **Fastest**: minimise total time across the qualifying families.
- **Cleanest**: minimise total dose subject to `time ≤ fastest · (1 + detourCap) + extraMinutes`. When the
  unconstrained cleanest violates the guard, λ is bisected (six iterations) between 0 and a large
  weight until the guard holds.
- **Balanced**: sweep the configured weights, normalise dose and time against the cleanest/fastest, and
  pick the candidate with the smallest `d + t` (the knee).
- **Product decision (deliberate deviation from the guide):** three cards — Fastest, Balanced,
  Cleanest — are labelled strictly by the objective that produced them. Two objectives that happen to
  land on the same time and exposure stay separate cards. A merge happens only when the underlying path
  is literally identical: the same leg sequence over the same edge set (edge hashes for road legs,
  pattern + board/alight stop for transit legs). Similar scores never merge.
- When transit is enabled but no transit candidate fits inside the time guard, the UI says so instead of
  silently showing a car-only result.
- Families: walk + transit (enabled transit modes), car only, and walk-only when under
  `routing.walkOnlyMaxKm`. Walk-only is allowed to win; the UI says so.

## 6. Validation (built in, shown publicly)

Leave-one-station-out: each station is predicted from the others with the same IDW settings. MAE, RMSE
and bias are stored in `model_validation`, shown on the Methodology page and the admin overview, and a
"Low confidence" note appears on results when the error is large.

With a small monitoring network the error is sizeable. Reporting it honestly is the point.

Live OpenAQ + CPCB stations, 8 December 2026: **5 stations, MAE 35.0 µg/m³, RMSE 38.7 µg/m³, bias
−4.1 µg/m³** (per-station errors from −47.1 to +46.4). A route is downgraded one confidence step and
carries the note "Low confidence: typical station error is about 35 µg/m³ (5 stations)" when the error
exceeds `validation.lowConfidenceMae` (15 µg/m³, the WHO 24-hour PM2.5 guideline). The previous
comparison against 25% of the 800 µg/m³ physical clamp (200 µg/m³) could never fire, so the banner was
silently dead; it now reflects the measured error.

## 7. Sensitivity

The engine is deterministic for given inputs. Sensitivity is expressed by perturbing each coefficient by
20% and re-running a fixed sample of journeys from the seeded dataset:

| Parameter group | Route changes | Comment |
| --- | --- | --- |
| `road.classFactor` (primary, residential) | highest | moves dose between the arterial and residential options |
| `field.idwPower`, `field.decayD0M` | medium | shifts the station/regional blend |
| `road.nearMajor.a`, `lambdaM` | medium | affects walking legs beside arterials |
| `met.windScale`, `road.greenB` | low | uniform shift, rarely changes the ranking |
| `routing.detourCap`, `extraMinutes` | low | changes the guard, not the ranking |

This table is a summary of the perturbation runs; re-run after changing coefficients.

## 8. Known limits

- Road-level concentrations are modelled estimates; the reporting error is on the Methodology page.
- BMTC timetables are approximate: waits use half the headway, not live arrivals.
- **Turn restrictions are not applied.** OSM restriction relations are not carried through the PBF →
  GeoJSON step, so a legal-looking U-turn at a no-U-turn junction can appear. Impact is a small
  underestimate of time on a minority of turns; exposure is barely affected because the extra distance is
  short. Fixing it needs relation parsing (nodes, ways and relations in one pass) plus turn-aware edges.
- **Landuse proximity is partial.** Green cover is a per-edge attribute and feeds the exposure model;
  the industrial / construction / quarry raster is built at data time but is not yet a per-edge term, so
  evidence for those sources is weaker than for traffic.
- **Seeded historical days reuse the current air field**, not archived station readings. Seeded data is
  tagged "Simulated" everywhere it appears and must never be read as history.
- Hotspot burden uses the origin and destination cells of each journey (the only cells a
  privacy-preserving event stores), not every cell along the path.
- Bus and metro hops follow the network: bus hops are routed along the drivable graph and metro hops use
  GTFS shapes, so there are no straight-line hops between stops. Metro depth (underground, elevated,
  at grade) is derived from OSM `tunnel`/`bridge` tags on nearby rail ways.

## 8a. Metro and bus: what actually happens

Metro routing works and is not a silent gap. A metro-only request (Indiranagar → MG Road) returns a
walk + Purple Line + walk itinerary; a bus-only request (Indiranagar → Koramangala) returns
walk + BMTC MF-5 + walk. The reason metro is rarely *seen* is objective dominance, not a missing shape
or access rule: when Car is also enabled, the car plan is both faster and lower-dose on short trips
(air-conditioned infiltration, a third of the travel time), so it wins fastest, balanced and cleanest.
On a longer Whitefield → Electronic City trip the cleanest objective does split from fastest, and the
UI now reports when no transit option fits inside the time guard. Remaining real limits: waits use
half the published headway (no live arrivals), and transfers are walking links between nearby stops
within `routing.maxAccessM`.

## 9. Data build status (7 December 2026)

Built from the Geofabrik Karnataka extract clipped to the service bbox, and from the BMTC and BMRCL GTFS
feeds published by the Vonter repositories:

| Artifact | Contents | Size |
| --- | --- | --- |
| `graph.bin` | 609,161 nodes, 1,309,001 directed edges, 2.62 M geometry points | 59.7 MB |
| `transit.bin` | 7,721 stops, 6,284 patterns, 158,364 hops, 6 time bands | 60.3 MB |

`npm run data:verify` checks connectivity, geometry bounds, non-finite and non-positive values, headway
sanity, band lookup and hop geometry, and runs an independent heap-based Dijkstra over 20 random
origin–destination pairs. `npm run check:routes` (API running) checks the route geometry rules: no vertex
gap over 300 m, legs meeting within 15 m, and bus-only trips returning walk + bus + walk.

Long straight OSM ways are subdivided at build time so no route leg jumps more than 300 m between
vertices; the line shape is unchanged, only its vertex density.

## 10. LLM model selection (status, 7 December 2026)

The admin-insight evidence→JSON task (Section 14.2) requires a model that returns strict JSON
validated by the `BodySchema` zod schema and cites only evidence keys present in the input. The
candidate names given for the Groq free tier (Beam 1.0, Nemotron 3.5 Lightning, Flint 1.1, Glyph
Cluster, Solar Pro 4, Solar Mini 4.5) are **not present in the Groq model catalogue** as of this
date; the live `/v1/models` endpoint returns `openai/gpt-oss-20b`, `openai/gpt-oss-120b`,
`qwen/qwen3.8-27b`, `allam-2-7b` and audio models only. The comparison (latency, zod-reject rate,
evidence-key citation rate) could not be run against the named candidates, so no model switch was
made and `GROQ_MODEL` stays at its configured default. The fallback chain
Gemini → Groq → deterministic template remains intact and is exercised by the existing insight
tests. Owner action: confirm the intended free-tier model identifiers with the provider and update
`GROQ_MODEL` in `.env`; re-run the insight evidence task before recording numbers here.
