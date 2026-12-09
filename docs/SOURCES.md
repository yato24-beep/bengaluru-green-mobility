# Sources, limits and licences

Checked **2026-12-07**. Free tiers change: re-verify before relying on a limit.

| Service | Used for | Key | Env | Free-tier notes | Licence / attribution |
| --- | --- | --- | --- | --- | --- |
| OpenFreeMap | Vector tiles + base styles | No | `VITE_MAP_STYLE_LIGHT/DARK` | No key, no request limit published | Map data © OpenStreetMap (ODbL); © OpenMapTiles (CC BY 4.0) |
| Photon (Komoot) | Place search, autocomplete, reverse | No | `PHOTON_URL` | Fair use; debounce 300 ms + cache + bbox bias | ODbL data |
| OpenAQ v3 | Station PM2.5/PM10 | Yes | `OPENAQ_API_KEY` | Free key; per-key rate limits (check docs.openaq.org) | CC BY 4.0 station data |
| data.gov.in (CPCB/KSPCB) | Official real-time CPCB readings | Yes | `DATAGOVIN_API_KEY`, `DATAGOVIN_RESOURCE_ID` | Free key; resource id rotates; shared demo keys return HTTP 429 | Government Open Data Licence – India |
| XKDR India air quality API | CPCB / KSPCB station readings mirrored hourly | Yes | `XKDR_API_KEY` | Free key on request; the published demo key works for trials but its export can lag days behind | Government Open Data Licence – India (CPCB source) |
| Open-Meteo | Weather + CAMS PM2.5 background and forecast | No | `OPEN_METEO_URL`, `OPEN_METEO_AQ_URL` | Free for non-commercial use | CC BY 4.0 |
| Geofabrik OSM extract | Roads, landuse | No | `OSM_PBF_URL` | Download in CI only | ODbL 1.0 |
| BMTC / BMRCL GTFS | Bus and metro stops, routes, timetables | No | `GTFS_BMTC_URL`, `GTFS_BMRCL_URL` | Unofficial community builds; verify freshness | Open data, see feed |
| TomTom Traffic (optional) | Live congestion sampling | Yes | `TOMTOM_API_KEY` | Free tier has a daily request quota; sampling is capped | TomTom terms |
| BMTC live ETA (optional) | First boarding wait | No official key | `BMTC_LIVE_BASE` | Unofficial and unstable; fails silently | — |
| Google Gemini | Admin insight text | Yes | `GEMINI_API_KEY`, `GEMINI_MODEL` | Free tier quotas; a daily call budget is enforced | Google API terms |
| Groq (optional) | LLM fallback | Yes | `GROQ_API_KEY`, `GROQ_MODEL` | Free tier | Groq terms |
| Neon Postgres | Admin analytics | Yes | `DATABASE_URL` | Free tier; pooled connection, max 3 clients | — |
| Render / Cloudflare Pages | Hosting | Accounts | — | Free tiers; API sleeps, UI wakes it | — |

## Verified endpoint shapes

- **OpenAQ v3**: `GET /v3/locations?coordinates=lat,lon&radius=25000&limit=200` with header
  `X-API-Key`; `GET /v3/parameters/2/latest?...` returns `{ results: [{ value, datetime.utc,
  coordinates, sensorsId, locationsId }] }`. Parameter 2 is PM2.5. Fields joined with the location list
  for names and coordinates.
- **data.gov.in**: `GET /resource/{id}?api-key=…&format=json&limit=2000` → `records[]` with
  `station`, `pollutant_id`, `pollutant_avg`, `latitude`, `longitude`, `last_update`. Parsing is
  tolerant because the schema varies by resource version.
- **XKDR**: `GET /v1/stations?city=Bengaluru` with `Authorization: Bearer <key>` returns station ids,
  names and coordinates; `GET /v1/measurements?city=Bengaluru&parameter=PM2.5&format=json&limit=…`
  returns raw rows with `station_id`, `period_start`, `mean`. Rows are naive timestamps in IST (UTC+05:30).
  The aggregated (`agg=hourly`) endpoint returns HTTP 500 when combined with `start`/`end`, so the client
  asks for raw rows over the last three days and keeps the newest row per station.
- **Open-Meteo**: `GET /v1/forecast?current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m`;
  air quality at `air-quality-api.open-meteo.com/v1/air-quality` with `current=pm2_5` and `hourly=pm2_5`.
  Multiple coordinates are comma-separated and return an array (used for the 4×4 CAMS lattice).
- **Photon**: `GET /api?q=…&bbox=minLon,minLat,maxLon,maxLat&limit=` and `GET /reverse?lat=&lon=`.
- **TomTom**: flow segment data by point, `unit=KPH`; the API samples at most 12 major-road points per
  TTL window and falls back to the time-of-day profile.

## Coefficient sources

`model.config.json` carries a `sourceUrl` per parameter. The most important:

- US EPA Exposure Factors Handbook, Chapter 6 (inhalation rates): <https://www.epa.gov/expobox/exposure-factors-handbook-chapter-6>
- WHO Global Air Quality Guidelines (2021): <https://www.who.int/publications/i/item/9789240034228>
- CPCB National Air Quality Index: <https://cpcb.nic.in/National-Air-Quality-Index/>
- OSM highway/width/maxspeed semantics: <https://wiki.openstreetmap.org/wiki/Key:highway>
- Open-Meteo docs: <https://open-meteo.com/en/docs>

Parameters without a defensible public value are labelled `assumption`; the Methodology page counts and
lists them. Replacing an assumption with a measured or literature value is a config-only change.
