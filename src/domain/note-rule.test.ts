import { describe, expect, it } from "vitest";
import { type DecisionEvidence, isNoteRequired, isOverride, MAX_NOTE_LENGTH } from "./note-rule";

const CASES: readonly (readonly [string, DecisionEvidence, boolean])[] = [
  ["no report", { failedChecks: 0, testdiff: { kind: "not-submitted" } }, false],
  [
    "0 findings",
    { failedChecks: 0, testdiff: { kind: "reported", findings: 0, allowed: 0 } },
    false,
  ],
  [
    "only allowed entries",
    { failedChecks: 0, testdiff: { kind: "reported", findings: 0, allowed: 3 } },
    false,
  ],
  ["a failed check", { failedChecks: 1, testdiff: { kind: "not-submitted" } }, true],
  ["a finding", { failedChecks: 0, testdiff: { kind: "reported", findings: 1, allowed: 0 } }, true],
  [
    "a failed check and a finding",
    { failedChecks: 2, testdiff: { kind: "reported", findings: 1, allowed: 1 } },
    true,
  ],
  ["an unreadable report", { failedChecks: 0, testdiff: { kind: "unreadable" } }, true],
];

describe("isNoteRequired", () => {
  it.each(CASES)("requires a note for needs-fix with %s", (_case, evidence) => {
    expect(isNoteRequired("needs-fix", evidence)).toBe(true);
  });

  it.each(CASES)("applies the note rule to an approval with %s", (_case, evidence, expected) => {
    expect(isNoteRequired("approved", evidence)).toBe(expected);
  });
});

describe("isOverride", () => {
  it.each(CASES)("is the note rule for an approved run with %s", (_case, evidence, expected) => {
    expect(isOverride("approved", evidence)).toBe(expected);
  });

  it.each(CASES)("is false for a needs-fix run with %s", (_case, evidence) => {
    expect(isOverride("needs-fix", evidence)).toBe(false);
  });

  it.each(CASES)("is false for a pending run with %s", (_case, evidence) => {
    expect(isOverride("pending", evidence)).toBe(false);
  });
});

describe("MAX_NOTE_LENGTH", () => {
  it("is 2000 characters", () => {
    expect(MAX_NOTE_LENGTH).toBe(2000);
  });
});
