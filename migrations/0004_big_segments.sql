-- Big segments: list-based segments whose members live in their own table, so they can
-- hold far more keys than a segment's JSON config. Members are merged into the payload
-- SDKs read, so every SDK evaluates them without a separate big segment store.
ALTER TABLE segments ADD COLUMN unbounded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE segments ADD COLUMN unbounded_context_kind TEXT NOT NULL DEFAULT 'user';
ALTER TABLE segments ADD COLUMN member_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE segment_members (
  segment_id TEXT NOT NULL REFERENCES segments(id) ON DELETE CASCADE,
  context_key TEXT NOT NULL,
  included INTEGER NOT NULL,               -- 1 included, 0 excluded
  PRIMARY KEY (segment_id, context_key)
);
