"use client";

// A client component: the lint allows only react, next/navigation and
// @/domain/note-rule here, so no server code reaches the browser.
import { useRouter } from "next/navigation";
import { type FormEvent, type JSX, useState } from "react";
import {
  type Decision,
  type DecisionEvidence,
  isNoteRequired,
  MAX_NOTE_LENGTH,
} from "@/domain/note-rule";

const DECISION_LABELS: Record<Decision, string> = {
  approved: "Approve",
  "needs-fix": "Needs fix",
};

const SAVED_MESSAGES: Record<Decision, string> = {
  approved: "The decision was saved: approved.",
  "needs-fix": "The decision was saved: needs fix.",
};

function countOf(count: number, singular: string, plural: string): string {
  return count === 1 ? `1 ${singular}` : `${count} ${plural}`;
}

/** What makes a note required to approve (R11), in words. */
function approvalReasons(evidence: DecisionEvidence): string[] {
  const reasons: string[] = [];
  if (evidence.failedChecks > 0) {
    reasons.push(countOf(evidence.failedChecks, "failed check", "failed checks"));
  }
  if (evidence.testdiff.kind === "reported" && evidence.testdiff.findings > 0) {
    reasons.push(countOf(evidence.testdiff.findings, "testdiff finding", "testdiff findings"));
  }
  if (evidence.testdiff.kind === "unreadable") {
    reasons.push("a testdiff report that cannot be read");
  }
  return reasons;
}

function noteRuleSentence(evidence: DecisionEvidence): string {
  const approval = isNoteRequired("approved", evidence)
    ? `A note is required to approve this run: it has ${approvalReasons(evidence).join(", ")}. `
    : "A note is optional to approve this run. ";
  return `${approval}A note is always required for needs fix.`;
}

function isErrorBody(value: unknown): value is { error: { code?: unknown; message?: unknown } } {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "object" &&
    value.error !== null
  );
}

/** The server's message, else its code, else the HTTP status. */
async function failureMessage(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => undefined);
  if (isErrorBody(body)) {
    if (typeof body.error.message === "string") {
      return body.error.message;
    }
    if (typeof body.error.code === "string") {
      return `The decision was not saved (${body.error.code}).`;
    }
  }
  return `The decision was not saved (HTTP ${response.status}).`;
}

/** The decision of the clicked submit button, from its `value`. */
function submittedDecision(event: FormEvent<HTMLFormElement>): Decision | undefined {
  const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
  const value = submitter?.getAttribute("value");
  return value === "approved" || value === "needs-fix" ? value : undefined;
}

export function DecisionForm({
  runId,
  evidence,
  note: initialNote,
}: {
  readonly runId: string;
  readonly evidence: DecisionEvidence;
  /** The current decision's note, or "". */
  readonly note: string;
}): JSX.Element {
  const router = useRouter();
  const [note, setNote] = useState(initialNote);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function sendDecision(status: Decision): Promise<void> {
    setIsSubmitting(true);
    try {
      const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, note }),
      });
      if (response.ok) {
        // The server stores a blank note as no note, so the field shows none either.
        if (note.trim() === "") {
          setNote("");
        }
        setSaved(SAVED_MESSAGES[status]);
        router.refresh();
      } else {
        setError(await failureMessage(response));
      }
    } catch {
      setError("The decision was not saved: the board did not answer.");
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const status = submittedDecision(event);
    if (status === undefined) {
      return;
    }
    setSaved("");
    // The same rule as the server's, checked first so a missing note costs no request.
    if (note.trim() === "" && isNoteRequired(status, evidence)) {
      setError(`${DECISION_LABELS[status]}: a note is required.`);
      return;
    }
    setError("");
    void sendDecision(status);
  }

  return (
    <form className="decision-form" onSubmit={handleSubmit}>
      <label htmlFor="decision-note">Note</label>
      <textarea
        id="decision-note"
        maxLength={MAX_NOTE_LENGTH}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <p>{noteRuleSentence(evidence)}</p>
      {/* Next.js adds its own route announcer with role="alert"; this one is inside the form. */}
      <p role="alert">{error}</p>
      {/* Next to the buttons, where the eye is after a click. */}
      <p role="status">{saved}</p>
      <button type="submit" value="approved" disabled={isSubmitting}>
        {DECISION_LABELS.approved}
      </button>{" "}
      <button type="submit" value="needs-fix" disabled={isSubmitting}>
        {DECISION_LABELS["needs-fix"]}
      </button>
    </form>
  );
}
