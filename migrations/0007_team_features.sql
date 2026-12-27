-- Custom roles (LaunchDarkly's policy language), teams, approvals and single sign-on.
CREATE TABLE custom_roles (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  base_permissions TEXT NOT NULL DEFAULT 'reader',   -- reader | no_access
  policy TEXT NOT NULL,                              -- JSON [{effect, actions | notActions, resources | notResources}]
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE users ADD COLUMN custom_roles TEXT NOT NULL DEFAULT '[]';   -- custom role keys
ALTER TABLE users ADD COLUMN sso_subject TEXT;

CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  custom_roles TEXT NOT NULL DEFAULT '[]',
  maintainers TEXT NOT NULL DEFAULT '[]',  -- member ids who may manage the team
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE team_members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, user_id)
);

-- {required, minNumApprovals, canReviewOwnRequest, canApplyDeclinedChanges, requiredApprovalTags}
ALTER TABLE environments ADD COLUMN approval_settings TEXT;

CREATE TABLE approval_requests (
  id TEXT PRIMARY KEY,
  env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  flag_key TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT,                       -- JSON semantic-patch instructions, or
  config TEXT,                             -- JSON full targeting for the environment
  base_version INTEGER,                    -- flag version in this environment when requested
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | completed | failed
  review_status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | declined
  requestor_id TEXT,
  requestor_name TEXT NOT NULL,
  notify TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  applied_at INTEGER,
  applied_by TEXT,
  result TEXT
);
CREATE INDEX approval_requests_env ON approval_requests(env_id, flag_key, created_at DESC);

CREATE TABLE approval_reviews (
  request_id TEXT NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
  member_id TEXT,
  member_name TEXT NOT NULL,
  kind TEXT NOT NULL,                      -- approve | decline | comment
  comment TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
