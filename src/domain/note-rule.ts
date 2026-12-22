// Only type imports: the decision form imports this file in the browser, and
// `testdiff-report.ts` uses `Buffer`.
import type { RunStatus } from "./run-filter";
import type { TestdiffSummary } from "./testdiff-report";

/** A decision is a status the run can move to; it never goes back to pending (R10). */
export type Decision = Exclude<RunStatus, "pending">;

/** What the note rule looks at. Evidence never changes after ingest (R1). */
export interface DecisionEvidence {
  readonly failedChecks: number;
  readonly testdiff: TestdiffSummary;
}

/** In characters, the JavaScript string `length`. */
export const MAX_NOTE_LENGTH = 2000;

/**
 * R11: a note is always required for `needs-fix`. An approval needs one when
 * the run has a failed check, a finding, or a report that cannot be read and
 * may hide findings. Allowed entries, skipped checks and a report that was not
 * submitted do not count (R12, R5).
 */
export function isNoteRequired(decision: Decision, evidence: DecisionEvidence): boolean {
  if (decision === "needs-fix" || evidence.failedChecks > 0) {
    return true;
  }
  switch (evidence.testdiff.kind) {
    case "unreadable":
      return true;
    case "reported":
      return evidence.testdiff.findings > 0;
    case "not-submitted":
      return false;
  }
}

/** R11: an approval that needed a note is shown as an override. */
export function isOverride(status: RunStatus, evidence: DecisionEvidence): boolean {
  return status === "approved" && isNoteRequired("approved", evidence);
}
