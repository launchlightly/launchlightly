-- LaunchLightly schema v1.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',      -- admin | writer | reader
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,                -- HMAC of the cookie value; the cookie itself is never stored
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE environments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#3b82f6',
  client_side_id TEXT NOT NULL UNIQUE,     -- public, used by browser SDKs
  mobile_key TEXT NOT NULL,                -- not secret, shown in the dashboard
  sdk_key_hint TEXT NOT NULL,              -- last 6 characters of the SDK key; the key itself is shown once
  secure_mode INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,      -- last version handed out to a flag or segment here
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (project_id, key)
);

CREATE TABLE sdk_keys (
  hash TEXT PRIMARY KEY,                   -- SHA-256 of the key
  env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                      -- sdk | mobile
  expires_at INTEGER,                      -- set on the old key during rotation
  created_at INTEGER NOT NULL
);
CREATE INDEX sdk_keys_env ON sdk_keys(env_id);

CREATE TABLE flags (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,                      -- boolean | string | number | json
  variations TEXT NOT NULL,                -- JSON [{value, name, description}]
  tags TEXT NOT NULL DEFAULT '[]',
  temporary INTEGER NOT NULL DEFAULT 1,
  client_side TEXT NOT NULL,               -- JSON {usingEnvironmentId, usingMobileKey}
  salt TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, key)
);

CREATE TABLE flag_envs (
  flag_id TEXT NOT NULL REFERENCES flags(id) ON DELETE CASCADE,
  env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  config TEXT NOT NULL,                    -- JSON targeting for this environment
  version INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (flag_id, env_id)
);
CREATE INDEX flag_envs_env ON flag_envs(env_id);

CREATE TABLE segments (
  id TEXT PRIMARY KEY,
  env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  config TEXT NOT NULL,                    -- JSON lists and rules
  salt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (env_id, key)
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor_id TEXT,
  actor_name TEXT NOT NULL,
  project_id TEXT,
  env_id TEXT,
  resource_kind TEXT NOT NULL,             -- project | environment | flag | segment | member | token
  resource_key TEXT NOT NULL,
  action TEXT NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  before TEXT,
  after TEXT
);
CREATE INDEX audit_project_at ON audit_log(project_id, at DESC);
CREATE INDEX audit_resource ON audit_log(resource_kind, resource_key);
