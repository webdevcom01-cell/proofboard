/** The `user_version` that a database holding `SCHEMA_SQL` carries. */
export const SCHEMA_VERSION = 1;

// A string and not a .sql file: the db module may not read files.
export const SCHEMA_SQL = `
CREATE TABLE runs (
  id            TEXT PRIMARY KEY,          -- crypto.randomUUID()
  repo          TEXT NOT NULL,
  branch        TEXT NOT NULL,
  commit_sha    TEXT NOT NULL,             -- 40 lowercase hex
  title         TEXT NOT NULL,
  pr_url        TEXT,
  testdiff      TEXT,                      -- raw report JSON, NULL when not submitted
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'needs-fix')),
  decision_note TEXT,
  decided_at    TEXT,
  created_at    TEXT NOT NULL              -- ISO 8601 UTC
);

CREATE TABLE checks (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id),
  position    INTEGER NOT NULL,            -- order in the submission
  name        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'skipped')),
  command     TEXT NOT NULL,
  duration_ms INTEGER,
  output_tail TEXT
);

CREATE TABLE artifacts (
  id            TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL REFERENCES runs(id),
  position      INTEGER NOT NULL,
  original_name TEXT NOT NULL,
  mime_type     TEXT NOT NULL,             -- detected from content
  size_bytes    INTEGER NOT NULL,
  sha256        TEXT NOT NULL
);

CREATE INDEX runs_repo_branch_created ON runs (repo, branch, created_at);
CREATE INDEX runs_status_created ON runs (status, created_at);
CREATE INDEX checks_run_position ON checks (run_id, position);
CREATE INDEX artifacts_run_position ON artifacts (run_id, position);
`;
