-- Phase 10: migration flags, progressive and guarded rollouts, holdouts, release pipelines.

-- Migration flags: { contextKind, stageCount, checkRatio }.
ALTER TABLE flags ADD COLUMN migration_settings TEXT;

-- Migration operation events from the SDKs' migration API, summed per hour.
CREATE TABLE migration_stats (
  env_id TEXT NOT NULL,
  flag_key TEXT NOT NULL,
  hour INTEGER NOT NULL,
  stage TEXT NOT NULL,
  operation TEXT NOT NULL,           -- read | write
  count INTEGER NOT NULL DEFAULT 0,
  old_invoked INTEGER NOT NULL DEFAULT 0,
  new_invoked INTEGER NOT NULL DEFAULT 0,
  old_errors INTEGER NOT NULL DEFAULT 0,
  new_errors INTEGER NOT NULL DEFAULT 0,
  old_latency_sum REAL NOT NULL DEFAULT 0,
  old_latency_n INTEGER NOT NULL DEFAULT 0,
  new_latency_sum REAL NOT NULL DEFAULT 0,
  new_latency_n INTEGER NOT NULL DEFAULT 0,
  checks INTEGER NOT NULL DEFAULT 0,
  inconsistent INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (env_id, flag_key, hour, stage, operation)
);

-- Experiments that LaunchLightly runs for a guarded rollout are hidden from the experiments list.
ALTER TABLE experiments ADD COLUMN managed_by TEXT;
ALTER TABLE experiments ADD COLUMN holdout_key TEXT;

-- Progressive and guarded rollouts on one flag rule, stepped by the environment's hub alarm.
CREATE TABLE rollouts (
  id TEXT PRIMARY KEY,
  env_id TEXT NOT NULL,
  flag_key TEXT NOT NULL,
  rule_id TEXT NOT NULL,             -- 'fallthrough' or a rule id
  kind TEXT NOT NULL,                -- progressive | guarded
  variation INTEGER NOT NULL,        -- what is being released
  control_variation INTEGER NOT NULL,
  context_kind TEXT NOT NULL DEFAULT 'user',
  seed INTEGER NOT NULL,
  steps TEXT NOT NULL,               -- JSON [{allocation 0-100000, durationMillis}]
  step_index INTEGER NOT NULL DEFAULT 0,
  step_started_at INTEGER NOT NULL,
  metrics TEXT NOT NULL DEFAULT '[]',    -- JSON [{key, regressionThreshold}]
  min_sample_size INTEGER NOT NULL DEFAULT 100,
  rollback_on_regression INTEGER NOT NULL DEFAULT 1,
  check_interval_ms INTEGER NOT NULL DEFAULT 60000,
  status TEXT NOT NULL,              -- running | completed | rolled_back | stopped
  previous_serve TEXT NOT NULL,
  experiment_id TEXT,
  result TEXT,
  next_at INTEGER,
  release_id TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX rollouts_env ON rollouts(env_id, status, next_at);
CREATE INDEX rollouts_flag ON rollouts(env_id, flag_key);

CREATE TABLE holdouts (
  id TEXT PRIMARY KEY,
  env_id TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL,              -- percent of contexts held out
  randomization_unit TEXT NOT NULL DEFAULT 'user',
  flag_key TEXT NOT NULL,            -- the flag that decides who is held out
  status TEXT NOT NULL DEFAULT 'enabled',   -- enabled | ended
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (env_id, key)
);

CREATE TABLE release_pipelines (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  phases TEXT NOT NULL,              -- JSON [{id, name, audiences: [{id, environmentKey, name, segmentKeys, configuration}]}]
  tags TEXT NOT NULL DEFAULT '[]',
  is_default INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (project_id, key)
);

CREATE TABLE flag_releases (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  flag_key TEXT NOT NULL,
  pipeline_key TEXT NOT NULL,
  release_variation INTEGER NOT NULL,
  phases TEXT NOT NULL,              -- JSON copy of the pipeline's phases with status, dates and rollout ids
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, flag_key)
);
