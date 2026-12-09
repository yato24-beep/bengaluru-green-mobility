-- Idempotent schema. Runs on boot behind a Postgres advisory lock.
CREATE TABLE IF NOT EXISTS trip_events (
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  origin_cell text NOT NULL,
  dest_cell text NOT NULL,
  modes_selected smallint NOT NULL,
  modes_used smallint NOT NULL,
  family text NOT NULL,
  depart_band text NOT NULL,
  minutes real,
  dose_ug real,
  baseline_minutes real,
  baseline_dose_ug real,
  avg_pm25 real,
  station_coverage real,
  status text NOT NULL,
  model_version text NOT NULL,
  simulated boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS trip_events_ts_idx ON trip_events (ts);
CREATE INDEX IF NOT EXISTS trip_events_origin_idx ON trip_events (origin_cell, ts);
CREATE INDEX IF NOT EXISTS trip_events_dest_idx ON trip_events (dest_cell, ts);
CREATE INDEX IF NOT EXISTS trip_events_simulated_idx ON trip_events (simulated);

CREATE TABLE IF NOT EXISTS exposure_snapshots (
  cell text,
  ts timestamptz,
  pm25 real,
  confidence real
);
CREATE INDEX IF NOT EXISTS exposure_snapshots_cell_idx ON exposure_snapshots (cell, ts);
CREATE UNIQUE INDEX IF NOT EXISTS exposure_snapshots_unique ON exposure_snapshots (cell, ts);

CREATE TABLE IF NOT EXISTS model_validation (
  ts timestamptz NOT NULL DEFAULT now(),
  n_stations int NOT NULL,
  mae real NOT NULL,
  rmse real NOT NULL,
  bias real NOT NULL
);

CREATE TABLE IF NOT EXISTS insights (
  id bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  cell text NOT NULL,
  evidence jsonb NOT NULL,
  body jsonb NOT NULL,
  model text NOT NULL,
  status text NOT NULL
);
CREATE INDEX IF NOT EXISTS insights_cell_idx ON insights (cell, created_at DESC);

CREATE TABLE IF NOT EXISTS upstream_status (
  name text PRIMARY KEY,
  ok boolean NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  detail text
);

CREATE TABLE IF NOT EXISTS hourly_cell_rollups (
  cell text NOT NULL,
  hour timestamptz NOT NULL,
  journeys int NOT NULL,
  avg_pm25 real,
  avg_dose real,
  PRIMARY KEY (cell, hour)
);
