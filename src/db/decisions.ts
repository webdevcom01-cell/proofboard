import type { Decision, DecisionEvidence } from "@/domain/note-rule";
import { summarizeTestdiff } from "@/domain/testdiff-report";
import type { DatabaseConnection } from "./connection";

export interface NewDecision {
  readonly status: Decision;
  /** As sent; absent means no note. */
  readonly note?: string;
  /** ISO 8601 UTC. */
  readonly decidedAt: string;
}

// The testdiff report is parsed in domain, not with SQLite JSON functions, for
// the same reason as in the run list: they fail on deep nesting that ingest accepts.
const FIND_EVIDENCE_SQL = `
SELECT
  (SELECT count(*) FROM checks
    WHERE checks.run_id = run.id AND checks.status = 'failed') AS failedChecks,
  run.testdiff
FROM runs AS run
WHERE run.id = ?`;

const SAVE_DECISION_SQL = `
UPDATE runs
SET status = @status, decision_note = @note, decided_at = @decidedAt
WHERE id = @runId`;

interface EvidenceRow {
  readonly failedChecks: number;
  readonly testdiff: string | null;
}

/** The evidence the note rule needs, or `undefined` for an unknown run. */
export function findDecisionEvidence(
  database: DatabaseConnection,
  runId: string,
): DecisionEvidence | undefined {
  const row = database.prepare<[string], EvidenceRow>(FIND_EVIDENCE_SQL).get(runId);
  if (row === undefined) {
    return undefined;
  }
  return { failedChecks: row.failedChecks, testdiff: summarizeTestdiff(row.testdiff) };
}

/**
 * Replaces the run's current decision (R10). Without a note, the note of an
 * earlier decision is cleared. No transaction with the evidence read: evidence
 * never changes (R1).
 */
export function saveDecision(
  database: DatabaseConnection,
  runId: string,
  decision: NewDecision,
): void {
  database.prepare(SAVE_DECISION_SQL).run({
    runId,
    status: decision.status,
    note: decision.note ?? null,
    decidedAt: decision.decidedAt,
  });
}
