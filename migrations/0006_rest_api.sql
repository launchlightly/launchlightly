-- Fields LaunchDarkly's REST API exposes (and tools like Terraform set), plus code references.
ALTER TABLE projects ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE projects ADD COLUMN default_client_side TEXT NOT NULL DEFAULT '{"usingEnvironmentId":false,"usingMobileKey":true}';

ALTER TABLE environments ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE environments ADD COLUMN default_ttl INTEGER NOT NULL DEFAULT 0;
ALTER TABLE environments ADD COLUMN default_track_events INTEGER NOT NULL DEFAULT 0;
ALTER TABLE environments ADD COLUMN require_comments INTEGER NOT NULL DEFAULT 0;
ALTER TABLE environments ADD COLUMN confirm_changes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE environments ADD COLUMN critical INTEGER NOT NULL DEFAULT 0;

ALTER TABLE flags ADD COLUMN custom_properties TEXT NOT NULL DEFAULT '{}';
ALTER TABLE flags ADD COLUMN maintainer_id TEXT;
ALTER TABLE flags ADD COLUMN deprecated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE flags ADD COLUMN default_on INTEGER;
ALTER TABLE flags ADD COLUMN default_off INTEGER;
ALTER TABLE flags ADD COLUMN archived_at INTEGER;
ALTER TABLE flags ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE segments ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';

ALTER TABLE users ADD COLUMN first_name TEXT;
ALTER TABLE users ADD COLUMN last_name TEXT;
ALTER TABLE users ADD COLUMN last_seen INTEGER;

-- Code references (the API that ld-find-code-refs reports to).
CREATE TABLE coderef_repos (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL DEFAULT 'custom',
  source_link TEXT NOT NULL DEFAULT '',
  commit_url_template TEXT NOT NULL DEFAULT '',
  hunk_url_template TEXT NOT NULL DEFAULT '',
  default_branch TEXT NOT NULL DEFAULT 'main',
  enabled INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE coderef_branches (
  repo_id TEXT NOT NULL REFERENCES coderef_repos(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  head TEXT NOT NULL,
  update_sequence_id INTEGER,
  sync_time INTEGER NOT NULL,
  refs TEXT NOT NULL DEFAULT '[]',         -- JSON [{path, hint, hunks: [{startingLineNumber, lines, projKey, flagKey, aliases}]}]
  PRIMARY KEY (repo_id, name)
);

CREATE TABLE coderef_extinctions (
  repo_id TEXT NOT NULL REFERENCES coderef_repos(id) ON DELETE CASCADE,
  branch TEXT NOT NULL,
  revision TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  time INTEGER NOT NULL,
  flag_key TEXT NOT NULL,
  proj_key TEXT NOT NULL
);
CREATE INDEX coderef_extinctions_flag ON coderef_extinctions(proj_key, flag_key);
