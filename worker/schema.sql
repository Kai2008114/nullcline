-- OpenEvo Desk schema (Cloudflare D1 / SQLite). Timestamps are unix seconds.
-- Contributors are identified only by a public GitHub handle: no names, no
-- e-mail addresses, no IP addresses.

CREATE TABLE IF NOT EXISTS tasks (
  id                   TEXT PRIMARY KEY,
  kind                 TEXT NOT NULL CHECK (kind IN ('compute', 'evidence')),
  scenario_id          TEXT NOT NULL,
  params_json          TEXT NOT NULL,
  seed                 INTEGER NOT NULL,
  engine_version       TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'verified')),
  required_consensus   INTEGER NOT NULL DEFAULT 2 CHECK (required_consensus >= 2),
  verified_hash        TEXT,
  verified_result_json TEXT,
  discovered_by        TEXT,
  created_at           INTEGER NOT NULL,
  verified_at          INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tasks_kind_status ON tasks (kind, status);

CREATE TABLE IF NOT EXISTS leases (
  lease_id   TEXT PRIMARY KEY,
  task_id    TEXT NOT NULL REFERENCES tasks (id),
  handle     TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (task_id, handle)
);
CREATE INDEX IF NOT EXISTS idx_leases_handle ON leases (handle);
CREATE INDEX IF NOT EXISTS idx_leases_expires ON leases (expires_at);

CREATE TABLE IF NOT EXISTS submissions (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id            TEXT NOT NULL REFERENCES tasks (id),
  handle             TEXT NOT NULL,
  state_hash         TEXT NOT NULL,
  result_json        TEXT NOT NULL,
  doi_citations_json TEXT NOT NULL DEFAULT '[]',
  created_at         INTEGER NOT NULL,
  UNIQUE (task_id, handle)
);
CREATE INDEX IF NOT EXISTS idx_submissions_handle ON submissions (handle);

-- Derived from submissions + tasks; recomputed for the agreeing handles
-- whenever a task is verified, so it can always be rebuilt.
CREATE TABLE IF NOT EXISTS leaderboard (
  handle                  TEXT PRIMARY KEY,
  verified_compute_tasks  INTEGER NOT NULL DEFAULT 0,
  verified_evidence_tasks INTEGER NOT NULL DEFAULT 0,
  discoveries             INTEGER NOT NULL DEFAULT 0,
  points                  INTEGER NOT NULL DEFAULT 0,
  updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_leaderboard_points ON leaderboard (points DESC);
