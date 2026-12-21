import type { Result } from "./result";

const CHECK_STATUSES = ["passed", "failed", "skipped"] as const;

export type CheckStatus = (typeof CHECK_STATUSES)[number];

export type CheckInput = {
  readonly name: string;
  readonly status: CheckStatus;
  readonly command: string;
  /** When present: whole milliseconds, a safe integer >= 0. */
  readonly durationMs?: number;
  /** At most 65536 UTF-8 bytes. */
  readonly outputTail?: string;
};

export type RunInput = {
  readonly repo: string;
  readonly branch: string;
  /** Lowercased, then must match ^[0-9a-f]{40}$. */
  readonly commitSha: string;
  readonly title: string;
  readonly prUrl?: string;
  /** At least one. */
  readonly checks: readonly CheckInput[];
};

const MAX_LABEL_LENGTH = 200;
const MAX_PR_URL_LENGTH = 500;
const MAX_COMMAND_LENGTH = 2000;
const MAX_CHECKS = 50;
const MAX_OUTPUT_TAIL_BYTES = 65536;
const COMMIT_SHA = /^[0-9a-f]{40}$/;

type Parsed<T> = Result<T, string>;
type JsonObject = Readonly<Record<string, unknown>>;

function succeed<T>(value: T): Parsed<T> {
  return { ok: true, value };
}

function fail(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseText(value: unknown, path: string, maxLength: number): Parsed<string> {
  if (value === undefined) {
    return fail(`${path}: is required`);
  }
  if (typeof value !== "string") {
    return fail(`${path}: must be a string`);
  }
  if (value.trim() === "") {
    return fail(`${path}: must not be blank`);
  }
  if (value.length > maxLength) {
    return fail(`${path}: must be at most ${maxLength} characters, got ${value.length}`);
  }
  return succeed(value);
}

function parseCommitSha(value: unknown): Parsed<string> {
  if (value === undefined) {
    return fail("commitSha: is required");
  }
  if (typeof value !== "string") {
    return fail("commitSha: must be a string");
  }
  const lowercased = value.toLowerCase();
  if (!COMMIT_SHA.test(lowercased)) {
    return fail("commitSha: must be the full commit SHA, 40 hexadecimal characters");
  }
  return succeed(lowercased);
}

function parsePrUrl(value: unknown): Parsed<string | undefined> {
  if (value === undefined) {
    return succeed(undefined);
  }
  if (typeof value !== "string") {
    return fail("prUrl: must be a string when present");
  }
  if (!value.startsWith("http://") && !value.startsWith("https://")) {
    return fail("prUrl: must start with http:// or https://");
  }
  if (value.length > MAX_PR_URL_LENGTH) {
    return fail(`prUrl: must be at most ${MAX_PR_URL_LENGTH} characters, got ${value.length}`);
  }
  return succeed(value);
}

function parseStatus(value: unknown, path: string): Parsed<CheckStatus> {
  if (value === undefined) {
    return fail(`${path}: is required`);
  }
  const status = CHECK_STATUSES.find((candidate) => candidate === value);
  if (status === undefined) {
    return fail(`${path}: must be "passed", "failed" or "skipped"`);
  }
  return succeed(status);
}

function parseDurationMs(value: unknown, path: string): Parsed<number | undefined> {
  if (value === undefined) {
    return succeed(undefined);
  }
  // The column is INTEGER, so a fraction or a value past the safe range would
  // not be stored as sent.
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return fail(`${path}: must be a whole number of milliseconds, 0 or greater, when present`);
  }
  return succeed(value);
}

function parseOutputTail(value: unknown, path: string): Parsed<string | undefined> {
  if (value === undefined) {
    return succeed(undefined);
  }
  if (typeof value !== "string") {
    return fail(`${path}: must be a string when present`);
  }
  const byteLength = Buffer.byteLength(value, "utf8");
  if (byteLength > MAX_OUTPUT_TAIL_BYTES) {
    return fail(
      `${path}: must be at most ${MAX_OUTPUT_TAIL_BYTES} bytes as UTF-8, got ${byteLength}`,
    );
  }
  return succeed(value);
}

function parseCheck(value: unknown, path: string): Parsed<CheckInput> {
  if (!isJsonObject(value)) {
    return fail(`${path}: must be an object`);
  }
  const name = parseText(value.name, `${path}.name`, MAX_LABEL_LENGTH);
  if (!name.ok) {
    return name;
  }
  const status = parseStatus(value.status, `${path}.status`);
  if (!status.ok) {
    return status;
  }
  const command = parseText(value.command, `${path}.command`, MAX_COMMAND_LENGTH);
  if (!command.ok) {
    return command;
  }
  const durationMs = parseDurationMs(value.durationMs, `${path}.durationMs`);
  if (!durationMs.ok) {
    return durationMs;
  }
  const outputTail = parseOutputTail(value.outputTail, `${path}.outputTail`);
  if (!outputTail.ok) {
    return outputTail;
  }
  return succeed({
    name: name.value,
    status: status.value,
    command: command.value,
    durationMs: durationMs.value,
    outputTail: outputTail.value,
  });
}

function parseChecks(value: unknown): Parsed<readonly CheckInput[]> {
  if (value === undefined) {
    return fail("checks: is required");
  }
  if (!Array.isArray(value)) {
    return fail("checks: must be an array");
  }
  if (value.length < 1 || value.length > MAX_CHECKS) {
    return fail(`checks: must hold 1 to ${MAX_CHECKS} checks, got ${value.length}`);
  }
  const checks: CheckInput[] = [];
  for (const [index, item] of value.entries()) {
    const check = parseCheck(item, `checks[${index}]`);
    if (!check.ok) {
      return check;
    }
    checks.push(check.value);
  }
  return succeed(checks);
}

/**
 * Validates the parsed JSON of the `run` part. Strings are kept as sent; only
 * `commitSha` is normalised, to lowercase. Unknown keys are ignored.
 */
export function parseRunInput(input: unknown): Parsed<RunInput> {
  if (!isJsonObject(input)) {
    return fail("run: must be a JSON object");
  }
  // Rejected rather than ignored, so a report is never dropped silently.
  if (Object.hasOwn(input, "testdiff")) {
    return fail("testdiff: is not supported yet; remove the field");
  }
  const repo = parseText(input.repo, "repo", MAX_LABEL_LENGTH);
  if (!repo.ok) {
    return repo;
  }
  const branch = parseText(input.branch, "branch", MAX_LABEL_LENGTH);
  if (!branch.ok) {
    return branch;
  }
  const commitSha = parseCommitSha(input.commitSha);
  if (!commitSha.ok) {
    return commitSha;
  }
  const title = parseText(input.title, "title", MAX_LABEL_LENGTH);
  if (!title.ok) {
    return title;
  }
  const prUrl = parsePrUrl(input.prUrl);
  if (!prUrl.ok) {
    return prUrl;
  }
  const checks = parseChecks(input.checks);
  if (!checks.ok) {
    return checks;
  }
  return succeed({
    repo: repo.value,
    branch: branch.value,
    commitSha: commitSha.value,
    title: title.value,
    prUrl: prUrl.value,
    checks: checks.value,
  });
}
