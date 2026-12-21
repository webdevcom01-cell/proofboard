import type { RunFilter, RunStatus } from "@/domain/run-filter";
import { summarizeTestdiff, type TestdiffSummary } from "@/domain/testdiff-report";
import type { DatabaseConnection } from "./connection";

export type RunListItem = {
  readonly id: string;
  readonly repo: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly title: string;
  readonly status: RunStatus;
  readonly failedChecks: number;
  /** R5: "not submitted" is its own kind, never 0 findings. */
  readonly testdiff: TestdiffSummary;
  readonly screenshots: number;
  /** R3: derived here, never stored. */
  readonly superseded: boolean;
};

const MAX_LISTED_RUNS = 100;

// "Newer" compares (created_at, rowid): rowid breaks the tie between runs that
// arrive in the same millisecond. The superseded subquery reads all runs, not
// only the ones this query lists, so a filter or the limit cannot hide the
// newer run. The testdiff counts are parsed in domain, not counted with SQLite
// JSON functions: those fail on deep nesting that ingest accepts, and one such
// report would break the whole list.
const LIST_RUNS_SQL = `
SELECT
  run.id,
  run.repo,
  run.branch,
  run.commit_sha AS commitSha,
  run.title,
  run.status,
  (SELECT count(*) FROM checks
    WHERE checks.run_id = run.id AND checks.status = 'failed') AS failedChecks,
  run.testdiff,
  (SELECT count(*) FROM artifacts WHERE artifacts.run_id = run.id) AS screenshots,
  run.status = 'pending' AND EXISTS (
    SELECT 1 FROM runs AS newer
    WHERE newer.repo = run.repo
      AND newer.branch = run.branch
      AND (newer.created_at, newer.rowid) > (run.created_at, run.rowid)
  ) AS superseded
FROM runs AS run
WHERE (@status IS NULL OR run.status = @status)
  AND (@repo IS NULL OR run.repo = @repo)
ORDER BY run.created_at DESC, run.rowid DESC
LIMIT @limit`;

type RunListRow = Omit<RunListItem, "superseded" | "testdiff"> & {
  readonly superseded: 0 | 1;
  readonly testdiff: string | null;
};

/** The newest runs that match the filter, newest first. No pagination. */
export function listRuns(database: DatabaseConnection, filter: RunFilter): RunListItem[] {
  const rows = database.prepare<unknown[], RunListRow>(LIST_RUNS_SQL).all({
    status: filter.status === "all" ? null : filter.status,
    repo: filter.repo ?? null,
    limit: MAX_LISTED_RUNS,
  });
  return rows.map((row) => ({
    ...row,
    testdiff: summarizeTestdiff(row.testdiff),
    superseded: row.superseded === 1,
  }));
}

/** The distinct `repo` values of all runs, sorted, for the repo filter. */
export function listRepos(database: DatabaseConnection): string[] {
  return database
    .prepare<unknown[], string>("SELECT DISTINCT repo FROM runs ORDER BY repo")
    .pluck()
    .all();
}
