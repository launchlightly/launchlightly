-- Phase 9: webhooks, audit log subscriptions (Slack, Microsoft Teams, Mattermost, Datadog),
-- flag triggers and data export destinations.

CREATE TABLE webhooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  secret TEXT,                       -- signs bodies (X-LD-Signature) when set
  bearer_token TEXT,
  statements TEXT NOT NULL DEFAULT '[]',
  on_ INTEGER NOT NULL DEFAULT 1,
  tags TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE audit_subscriptions (
  id TEXT PRIMARY KEY,
  integration_key TEXT NOT NULL,     -- slack | msteams | mattermost | datadog
  name TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  statements TEXT NOT NULL DEFAULT '[]',
  on_ INTEGER NOT NULL DEFAULT 1,
  tags TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE INDEX audit_subscriptions_key ON audit_subscriptions(integration_key);

-- One row per message to send. The Notifier Durable Object fills it from the audit log and
-- works through it, retrying failures with backoff.
CREATE TABLE deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_kind TEXT NOT NULL,         -- webhook | subscription
  target_id TEXT NOT NULL,
  audit_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | ok | failed
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  response_code INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER
);
CREATE INDEX deliveries_due ON deliveries(status, next_at);
CREATE INDEX deliveries_target ON deliveries(target_kind, target_id, id DESC);

-- Where the Notifier has read the audit log up to. Starts at the newest entry, so changes
-- made before this migration are never sent.
CREATE TABLE notifier_state (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
INSERT INTO notifier_state (k, v) SELECT 'cursor', COALESCE(MAX(id), 0) FROM audit_log;

CREATE TABLE flag_triggers (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  env_id TEXT NOT NULL,
  flag_key TEXT NOT NULL,
  integration_key TEXT NOT NULL,
  instructions TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  secret_hash TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  maintainer_id TEXT,
  trigger_count INTEGER NOT NULL DEFAULT 0,
  last_triggered_at INTEGER,
  recent_bodies TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE INDEX flag_triggers_flag ON flag_triggers(project_id, flag_key, env_id);

CREATE TABLE destinations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  env_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,                -- segment | mparticle | azure-event-hubs | http
  config TEXT NOT NULL DEFAULT '{}',
  on_ INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  maintainer_id TEXT,
  sent_count INTEGER NOT NULL DEFAULT 0,
  last_sent_at INTEGER,
  last_error TEXT,
  last_error_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX destinations_env ON destinations(env_id);
