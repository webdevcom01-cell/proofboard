import type { RunStatus } from "@/domain/run-filter";
import type { CheckStatus } from "@/domain/run-input";
import { summarizeTestdiff, type TestdiffSummary } from "@/domain/testdiff-report";
import type { DatabaseConnection } from "./connection";
import { SUPERSEDED_SQL } from "./superseded";

export interface CheckDetail {
  readonly name: string;
  readonly status: CheckStatus;
  readonly command: string;
  /** Absent when not submitted; 0 is a submitted duration. */
  readonly durationMs?: number;
  /** Absent when not submitted; "" is a submitted, empty output. */
  readonly outputTail?: string;
}

export interface ScreenshotDetail {
  /** The artifact id, served by `GET /api/artifacts/[id]`. */
  readonly id: string;
  /** As sent, for display only. */
  readonly originalName: string;
}

export interface RunDetail {
  readonly id: string;
  readonly repo: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly title: string;
  readonly prUrl?: string;
  readonly status: RunStatus;
  /** ISO 8601 UTC. */
  readonly createdAt: string;
  /** R3: derived here, never stored. */
  readonly superseded: boolean;
  /** R5: "not submitted" is its own kind, never 0 findings. */
  readonly testdiff: TestdiffSummary;
  /** In submission order. */
  readonly checks: readonly CheckDetail[];
  /** In submission order. */
  readonly screenshots: readonly ScreenshotDetail[];
}

const FIND_RUN_SQL = `
SELECT
  run.id,
  run.repo,
  run.branch,
  run.commit_sha AS commitSha,
  run.title,
  run.pr_url AS prUrl,
  run.status,
  run.created_at AS createdAt,
  run.testdiff,
  ${SUPERSEDED_SQL} AS superseded
FROM runs AS run
WHERE run.id = ?`;

const FIND_CHECKS_SQL = `
SELECT name, status, command, duration_ms AS durationMs, output_tail AS outputTail
FROM checks WHERE run_id = ? ORDER BY position`;

const FIND_SCREENSHOTS_SQL = `
SELECT id, original_name AS originalName
FROM artifacts WHERE run_id = ? ORDER BY position`;

interface RunRow {
  readonly id: string;
  readonly repo: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly title: string;
  readonly prUrl: string | null;
  readonly status: RunStatus;
  readonly createdAt: string;
  readonly testdiff: string | null;
  readonly superseded: 0 | 1;
}

interface CheckRow {
  readonly name: string;
  readonly status: CheckStatus;
  readonly command: string;
  readonly durationMs: number | null;
  readonly outputTail: string | null;
}

function toCheckDetail(row: CheckRow): CheckDetail {
  const { durationMs, outputTail, ...required } = row;
  return {
    ...required,
    ...(durationMs !== null && { durationMs }),
    ...(outputTail !== null && { outputTail }),
  };
}

/** The run with exactly this id, or `undefined`. The id is only a SQL parameter. */
export function findRunDetail(database: DatabaseConnection, id: string): RunDetail | undefined {
  const row = database.prepare<[string], RunRow>(FIND_RUN_SQL).get(id);
  if (row === undefined) {
    return undefined;
  }
  const { prUrl, testdiff, superseded, ...fields } = row;
  const checks = database.prepare<[string], CheckRow>(FIND_CHECKS_SQL).all(id);
  const screenshots = database.prepare<[string], ScreenshotDetail>(FIND_SCREENSHOTS_SQL).all(id);
  return {
    ...fields,
    ...(prUrl !== null && { prUrl }),
    superseded: superseded === 1,
    testdiff: summarizeTestdiff(testdiff),
    checks: checks.map(toCheckDetail),
    screenshots,
  };
}
