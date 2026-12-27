-- Metrics, experiments and the exposures and conversions they are measured from.
CREATE TABLE metrics (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,                      -- custom | pageview | click
  event_key TEXT,                          -- for custom metrics; page view and click metrics use `key`
  is_numeric INTEGER NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT '',
  success_criteria TEXT NOT NULL DEFAULT 'HigherThanBaseline',
  urls TEXT NOT NULL DEFAULT '[]',         -- JSON [{kind: exact|canonical|substring|regex, url|substring|pattern}]
  selector TEXT,                           -- CSS selector for click metrics
  tags TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, key)
);

CREATE TABLE experiments (
  id TEXT PRIMARY KEY,
  env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  hypothesis TEXT NOT NULL DEFAULT '',
  flag_key TEXT NOT NULL,
  rule_id TEXT NOT NULL,                   -- 'fallthrough' or a rule id
  context_kind TEXT NOT NULL DEFAULT 'user',
  treatments TEXT NOT NULL,                -- JSON [{name, variation, allocation (0-100000), baseline}]
  metric_keys TEXT NOT NULL,               -- JSON [key, ...]; the first is the primary metric
  status TEXT NOT NULL DEFAULT 'not_started', -- not_started | running | stopped
  iteration INTEGER NOT NULL DEFAULT 0,
  previous_serve TEXT,                     -- JSON of what the rule served before the experiment
  started_at INTEGER,
  stopped_at INTEGER,
  winner_variation INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (env_id, key)
);
CREATE INDEX experiments_running ON experiments(env_id, status, flag_key);

CREATE TABLE exp_exposures (
  experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  iteration INTEGER NOT NULL,
  context_key TEXT NOT NULL,
  variation INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  PRIMARY KEY (experiment_id, iteration, context_key)
);

CREATE TABLE exp_conversions (
  experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  iteration INTEGER NOT NULL,
  metric_key TEXT NOT NULL,
  context_key TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  sum REAL NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  PRIMARY KEY (experiment_id, iteration, metric_key, context_key)
);
