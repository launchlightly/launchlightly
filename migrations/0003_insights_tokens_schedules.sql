-- Evaluation counts from SDK summary events, per hour.
CREATE TABLE eval_counts (
  env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  flag_key TEXT NOT NULL,
  variation INTEGER NOT NULL,              -- -1 when the SDK served its default value
  hour INTEGER NOT NULL,                   -- unix hour (ms / 3600000)
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (env_id, flag_key, variation, hour)
);

-- Custom event counts per hour.
CREATE TABLE custom_counts (
  env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL,
  hour INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  sum REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (env_id, event_key, hour)
);

-- Contexts seen in index, identify and feature events (latest attributes win).
CREATE TABLE contexts (
  env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT,
  attributes TEXT NOT NULL,                -- JSON of the single-kind context
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (env_id, kind, key)
);
CREATE INDEX contexts_seen ON contexts(env_id, last_seen DESC);

-- SDK instances from diagnostic events.
CREATE TABLE sdk_instances (
  env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL,
  source TEXT NOT NULL,                    -- server | client | mobile
  sdk TEXT NOT NULL,
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (env_id, instance_id)
);

-- API access tokens for the REST API.
CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  hint TEXT NOT NULL,
  role TEXT NOT NULL,                      -- admin | writer | reader (capped at the creator's role)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_used INTEGER
);

-- Flag changes to apply later, executed by the environment's hub alarm.
CREATE TABLE scheduled_changes (
  id TEXT PRIMARY KEY,
  env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  flag_key TEXT NOT NULL,
  execute_at INTEGER NOT NULL,
  instructions TEXT NOT NULL,              -- JSON semantic-patch instructions
  comment TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | done | failed
  result TEXT
);
CREATE INDEX scheduled_due ON scheduled_changes(env_id, status, execute_at);
