import type { Result } from "./result";

/**
 * What Proof Board requires of a testdiff v0.2 report. Everything else in it is
 * kept as sent, because the testdiff contract tells consumers to ignore what they
 * do not know.
 */
export interface TestdiffReport {
  readonly schemaVersion: 1;
  readonly head: { readonly commit: string };
  readonly findings: readonly unknown[];
  readonly allowed: readonly unknown[];
}

/** What the list shows for a run's report. Not submitted is never 0 (R5). */
export type TestdiffSummary =
  | { readonly kind: "not-submitted" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "reported"; readonly findings: number; readonly allowed: number };

const MAX_REPORT_BYTES = 1048576;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const INVALID_COMMIT_SHA = "must be the full commit SHA, 40 hexadecimal characters";

type Parsed<T> = Result<T, string>;
type JsonObject = Readonly<Record<string, unknown>>;

function fail(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The one commit SHA rule, for `commitSha` and `head.commit`. Returns the
 * lowercased SHA, or the error for `path`.
 */
export function parseCommitShaText(value: unknown, path: string): Parsed<string> {
  const lowercased = typeof value === "string" ? value.toLowerCase() : undefined;
  if (lowercased === undefined || !COMMIT_SHA.test(lowercased)) {
    return fail(`${path}: ${INVALID_COMMIT_SHA}`);
  }
  return { ok: true, value: lowercased };
}

/**
 * The shape check that ingest and reading share. `path` prefixes the errors.
 * The returned `head.commit` is lowercased.
 */
export function checkTestdiffShape(value: unknown, path: string): Parsed<TestdiffReport> {
  if (!isJsonObject(value)) {
    return fail(`${path}: must be an object`);
  }
  if (value.schemaVersion !== 1) {
    return fail(`${path}.schemaVersion: must be the number 1`);
  }
  if (!isJsonObject(value.head)) {
    return fail(`${path}.head: must be an object`);
  }
  const commit = parseCommitShaText(value.head.commit, `${path}.head.commit`);
  if (!commit.ok) {
    return commit;
  }
  if (!Array.isArray(value.findings)) {
    return fail(`${path}.findings: must be an array`);
  }
  if (!Array.isArray(value.allowed)) {
    return fail(`${path}.allowed: must be an array`);
  }
  return {
    ok: true,
    value: {
      schemaVersion: 1,
      head: { commit: commit.value },
      findings: value.findings,
      allowed: value.allowed,
    },
  };
}

function serialize(report: unknown): Parsed<string> {
  try {
    return { ok: true, value: JSON.stringify(report) };
  } catch (err) {
    // JSON.stringify recurses and runs out of stack on extremely deep nesting.
    if (err instanceof RangeError) {
      return fail("testdiff: is nested too deeply to serialize");
    }
    throw err;
  }
}

/**
 * Validates the `testdiff` field of a submission against the run's lowercased
 * `commitSha` (R6). Returns the report as compact JSON text, the text that is
 * stored, or `undefined` when no report was sent.
 */
export function parseTestdiff(value: unknown, commitSha: string): Parsed<string | undefined> {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  const report = checkTestdiffShape(value, "testdiff");
  if (!report.ok) {
    return report;
  }
  // The shape check lowercased head.commit for this comparison only: the
  // report is stored as sent.
  const headCommit = report.value.head.commit;
  if (headCommit !== commitSha) {
    return fail(`testdiff.head.commit: must equal commitSha ${commitSha}, got ${headCommit}`);
  }
  const text = serialize(value);
  if (!text.ok) {
    return text;
  }
  const byteLength = Buffer.byteLength(text.value, "utf8");
  if (byteLength > MAX_REPORT_BYTES) {
    return fail(
      `testdiff: must be at most ${MAX_REPORT_BYTES} bytes as compact UTF-8 JSON, got ${byteLength}`,
    );
  }
  return text;
}

/** A stored report as read back: the one place that parses and checks it. */
export type StoredTestdiff =
  | { readonly kind: "not-submitted" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "reported"; readonly report: TestdiffReport };

/** Reads a stored report, or `null` when none was submitted. Never throws. */
export function readTestdiff(stored: string | null): StoredTestdiff {
  if (stored === null) {
    return { kind: "not-submitted" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return { kind: "unreadable" };
  }
  const report = checkTestdiffShape(parsed, "testdiff");
  return report.ok ? { kind: "reported", report: report.value } : { kind: "unreadable" };
}

/** Summarizes a stored report, or `null` when none was submitted. Never throws. */
export function summarizeTestdiff(stored: string | null): TestdiffSummary {
  const read = readTestdiff(stored);
  if (read.kind !== "reported") {
    return read;
  }
  return {
    kind: "reported",
    findings: read.report.findings.length,
    allowed: read.report.allowed.length,
  };
}
