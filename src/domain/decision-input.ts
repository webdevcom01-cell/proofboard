import { type Decision, MAX_NOTE_LENGTH } from "./note-rule";
import type { Result } from "./result";
import { isJsonObject } from "./testdiff-report";

export interface DecisionInput {
  readonly status: Decision;
  /** As sent. Absent when no note or a blank note was sent. */
  readonly note?: string;
}

const DECISIONS: readonly Decision[] = ["approved", "needs-fix"];

function fail(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}

/**
 * Validates the body of `POST /api/runs/[id]/decision`. Whether the run needs
 * a note is decided later, against its evidence (R11). Unknown fields are
 * ignored.
 */
export function parseDecisionInput(value: unknown): Result<DecisionInput, string> {
  if (!isJsonObject(value)) {
    return fail("The body must be a JSON object.");
  }
  const status = DECISIONS.find((decision) => decision === value.status);
  if (status === undefined) {
    return fail('status: must be "approved" or "needs-fix"');
  }
  const { note } = value;
  if (note === undefined) {
    return { ok: true, value: { status } };
  }
  if (typeof note !== "string") {
    return fail("note: must be a string when present");
  }
  // Checked before the blank check, so an over-long note of spaces is rejected.
  if (note.length > MAX_NOTE_LENGTH) {
    return fail(`note: must be at most ${MAX_NOTE_LENGTH} characters, got ${note.length}`);
  }
  // A blank note is no note; any other note is stored as sent.
  if (note.trim() === "") {
    return { ok: true, value: { status } };
  }
  return { ok: true, value: { status, note } };
}
