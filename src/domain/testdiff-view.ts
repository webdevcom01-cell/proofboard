import type { Result } from "./result";
import { isJsonObject, readTestdiff } from "./testdiff-report";

/** One labelled value of a finding, as text. */
export interface DetailView {
  readonly label: string;
  readonly value: string;
}

/** Compact JSON text, or a sentence when the value is nested too deeply to serialize. */
export type RawJson = Result<string, string>;

/**
 * A finding of a known kind with every required field is readable; anything else
 * is generic and keeps its raw JSON, so nothing in a report is ever left out.
 */
export type FindingView =
  | {
      readonly form: "known";
      readonly kind: string;
      /** `path`, with `:line` when the finding has a line. */
      readonly location: string;
      readonly details: readonly DetailView[];
    }
  | {
      readonly form: "generic";
      /** Absent when `kind` is not a string. */
      readonly kind?: string;
      /** Absent when neither `path` nor `line` has the right type. */
      readonly location?: string;
      readonly raw: RawJson;
    };

export type AllowedView =
  | {
      readonly form: "known";
      readonly finding: FindingView;
      readonly reason: string;
      readonly source: string;
    }
  | { readonly form: "raw"; readonly raw: RawJson };

/** What the run page shows for a run's report. Not submitted is never 0 (R5). */
export type TestdiffView =
  | { readonly kind: "not-submitted" }
  | { readonly kind: "unreadable"; readonly stored: string }
  | {
      readonly kind: "reported";
      readonly findings: readonly FindingView[];
      readonly allowed: readonly AllowedView[];
    };

type JsonObject = Readonly<Record<string, unknown>>;

const TOO_DEEP = "This value is nested too deeply to show.";

export function toRawJson(value: unknown): RawJson {
  try {
    // Compact, never indented: indentation turns a small, deeply nested report into megabytes.
    return { ok: true, value: JSON.stringify(value) };
  } catch (err) {
    // JSON.stringify recurses and runs out of stack on extremely deep nesting.
    if (err instanceof RangeError) {
      return { ok: false, error: TOO_DEEP };
    }
    throw err;
  }
}

function stringField(finding: JsonObject, name: string): string | undefined {
  const value = finding[name];
  return typeof value === "string" ? value : undefined;
}

function numberField(finding: JsonObject, name: string): number | undefined {
  const value = finding[name];
  return typeof value === "number" ? value : undefined;
}

function locationOf(path: string | undefined, line: number | undefined): string | undefined {
  if (path === undefined) {
    return line === undefined ? undefined : `line ${line}`;
  }
  return line === undefined ? path : `${path}:${line}`;
}

type Details = readonly DetailView[] | undefined;

function detail(label: string, value: string | number | undefined): DetailView | undefined {
  return value === undefined ? undefined : { label, value: String(value) };
}

/** Every detail, or `undefined` when one of them is missing or of the wrong type. */
function allDetails(...details: readonly (DetailView | undefined)[]): Details {
  const complete = details.filter((item) => item !== undefined);
  return complete.length === details.length ? complete : undefined;
}

function testDeletedDetails(finding: JsonObject): Details {
  const basePath = stringField(finding, "basePath");
  const baseLine = numberField(finding, "baseLine");
  return allDetails(
    detail("Test", stringField(finding, "testName")),
    detail(
      "Was at",
      basePath !== undefined && baseLine !== undefined ? `${basePath}:${baseLine}` : undefined,
    ),
  );
}

function onlyAddedDetails(finding: JsonObject): Details {
  const target = finding.target;
  if (!isJsonObject(target)) {
    return undefined;
  }
  return allDetails(
    detail("Target type", stringField(target, "type")),
    detail("Target name", stringField(target, "name")),
  );
}

/**
 * The details of each known kind of testdiff v0.2.0, besides `kind`, `path` and
 * `line`. A switch, not an object lookup, so a kind such as `__proto__` is unknown.
 */
function knownDetails(kind: string, finding: JsonObject): Details | "unknown" {
  switch (kind) {
    case "file-deleted":
      return [];
    case "test-deleted":
      return testDeletedDetails(finding);
    case "test-disabled":
      return allDetails(
        detail("Test", stringField(finding, "testName")),
        detail("Modifier", stringField(finding, "modifier")),
        detail("Applied to", stringField(finding, "appliedTo")),
      );
    case "only-added":
      return onlyAddedDetails(finding);
    case "expect-count-decreased":
      return allDetails(
        detail("Test", stringField(finding, "testName")),
        detail("Count before", numberField(finding, "baseCount")),
        detail("Count after", numberField(finding, "headCount")),
      );
    case "literal-changed":
      return allDetails(
        detail("Test", stringField(finding, "testName")),
        detail("Matcher", stringField(finding, "matcher")),
        detail("Before", stringField(finding, "baseExpected")),
        detail("After", stringField(finding, "headExpected")),
      );
    case "allow-missing-reason":
      return allDetails(detail("Source", stringField(finding, "source")));
    default:
      return "unknown";
  }
}

/** Kinds whose `line` is optional; for the others it is required. */
const LINE_OPTIONAL = new Set(["file-deleted", "test-deleted"]);

function viewObjectFinding(finding: JsonObject): FindingView {
  const kind = stringField(finding, "kind");
  const path = stringField(finding, "path");
  const line = numberField(finding, "line");
  const location = locationOf(path, line);
  if (kind !== undefined && path !== undefined && location !== undefined) {
    const details = knownDetails(kind, finding);
    const hasLine = line !== undefined || LINE_OPTIONAL.has(kind);
    if (details !== "unknown" && details !== undefined && hasLine) {
      return { form: "known", kind, location, details };
    }
  }
  return {
    form: "generic",
    ...(kind !== undefined && { kind }),
    ...(location !== undefined && { location }),
    raw: toRawJson(finding),
  };
}

/** A readable view of one finding. Never throws. */
export function viewFinding(finding: unknown): FindingView {
  return isJsonObject(finding)
    ? viewObjectFinding(finding)
    : { form: "generic", raw: toRawJson(finding) };
}

function sourceText(source: unknown): string | undefined {
  if (!isJsonObject(source)) {
    return undefined;
  }
  const line = numberField(source, "line");
  if (line === undefined) {
    return undefined;
  }
  if (source.type === "allow-file") {
    return `.testdiff-allow, line ${line}`;
  }
  const path = stringField(source, "path");
  if (source.type === "marker" && path !== undefined) {
    return `marker at ${path}:${line}`;
  }
  return undefined;
}

/** A readable view of one allowed entry, or its raw JSON. Never throws. */
export function viewAllowed(entry: unknown): AllowedView {
  if (isJsonObject(entry) && isJsonObject(entry.finding)) {
    const reason = stringField(entry, "reason");
    const source = sourceText(entry.source);
    if (reason !== undefined && reason.trim() !== "" && source !== undefined) {
      return { form: "known", finding: viewFinding(entry.finding), reason, source };
    }
  }
  return { form: "raw", raw: toRawJson(entry) };
}

/** The view of a stored report, or `null` when none was submitted. Never throws. */
export function viewTestdiff(stored: string | null): TestdiffView {
  if (stored === null) {
    return { kind: "not-submitted" };
  }
  const read = readTestdiff(stored);
  if (read.kind !== "reported") {
    return { kind: "unreadable", stored };
  }
  return {
    kind: "reported",
    findings: read.report.findings.map(viewFinding),
    allowed: read.report.allowed.map(viewAllowed),
  };
}
