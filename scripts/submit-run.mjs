#!/usr/bin/env node
// @ts-check
/**
 * Sends the evidence of one run to Proof Board (DESIGN.md section 7): runs the
 * checks, optionally testdiff, collects the images and sends everything in one
 * `POST /api/runs`. Everything the board could reject is checked before the
 * first check runs, so a long run is never lost at the end.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

// The board's limits (DESIGN.md section 4).
const NAME_LIMIT = 200;
const COMMAND_LIMIT = 2000;
const PR_URL_LIMIT = 500;
const MAX_CHECKS = 50;
const OUTPUT_TAIL_BYTES = 65536;
const MAX_SCREENSHOTS = 20;
const SCREENSHOT_BYTES = 10485760;
const SCREENSHOT_NAME_LIMIT = 255;
const TESTDIFF_REPORT_BYTES = 1048576;

// A cut start leaves at most 3 continuation bytes, and every byte after them
// decodes to at least one byte of UTF-8, so this many raw bytes always fill
// the tail once decoded.
const RAW_TAIL_BYTES = OUTPUT_TAIL_BYTES + 3;
// testdiff indents its report, so an accepted report can print over 1 MB.
const TESTDIFF_MAX_BUFFER = 256 * 1024 * 1024;
const SCREENSHOT_EXTENSION = /\.(png|jpe?g|webp)$/i;

/** @typedef {{ name: string, status: "passed" | "failed", command: string, durationMs: number, outputTail: string }} Check */
/** @typedef {{ name: string, bytes: Uint8Array<ArrayBuffer> }} Screenshot */
/** @typedef {{ commitSha: string, branch: string }} Repository */
/**
 * @typedef {object} Options
 * @property {URL} url
 * @property {string} repo
 * @property {string} title
 * @property {{ name: string, command: string }[]} checks
 * @property {string | undefined} base
 * @property {string | undefined} screenshots
 * @property {string | undefined} prUrl
 * @property {string} testdiffBin
 */
/** @typedef {{ report: unknown } | { check: Check }} TestdiffResult */

class Failure extends Error {
  /**
   * @param {number} exitCode
   * @param {string} message
   */
  constructor(exitCode, message) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** @param {string} message */
function invalid(message) {
  return new Failure(2, message);
}

/** @param {unknown} error */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {string} label
 * @param {string} value
 * @param {number} limit
 */
function requireText(label, value, limit) {
  if (value.trim() === "") {
    throw invalid(`${label} must not be blank`);
  }
  if (value.length > limit) {
    throw invalid(`${label} must be at most ${limit} characters, got ${value.length}`);
  }
}

/** @param {string[]} args */
function readArguments(args) {
  try {
    return parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        url: { type: "string" },
        repo: { type: "string" },
        title: { type: "string" },
        check: { type: "string", multiple: true },
        base: { type: "string" },
        screenshots: { type: "string" },
        "pr-url": { type: "string" },
        "testdiff-bin": { type: "string" },
      },
    }).values;
  } catch (error) {
    throw invalid(messageOf(error));
  }
}

/** @param {string | undefined} value */
function parseBoardUrl(value) {
  if (value === undefined) {
    throw invalid("--url is required");
  }
  /** @type {URL} */
  let url;
  try {
    url = new URL(value);
  } catch {
    throw invalid(`--url is not a URL: ${value}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw invalid(`--url must be an http: or https: URL, got ${url.protocol}`);
  }
  return url;
}

/** @param {string[]} values */
function parseChecks(values) {
  return values.map((value) => {
    const separator = value.indexOf("=");
    if (separator === -1) {
      throw invalid(`--check must be "<name>=<command>", got ${value}`);
    }
    const name = value.slice(0, separator);
    const command = value.slice(separator + 1);
    requireText("a check name", name, NAME_LIMIT);
    requireText(`the command of check ${name}`, command, COMMAND_LIMIT);
    return { name, command };
  });
}

/** The executable that `--base` runs (DESIGN.md section 7). */
function findTestdiff() {
  const local = path.join("node_modules", ".bin", "testdiff");
  return existsSync(local) ? local : "testdiff";
}

/**
 * @param {string[]} args
 * @returns {Options}
 */
function parseOptions(args) {
  const values = readArguments(args);
  const url = parseBoardUrl(values.url);
  if (values.repo === undefined || values.title === undefined) {
    throw invalid("--repo and --title are required");
  }
  requireText("--repo", values.repo, NAME_LIMIT);
  requireText("--title", values.title, NAME_LIMIT);
  const checks = parseChecks(values.check ?? []);
  // A failed testdiff adds one check, and the board accepts at most 50.
  const maxChecks = values.base === undefined ? MAX_CHECKS : MAX_CHECKS - 1;
  if (checks.length < 1 || checks.length > maxChecks) {
    throw invalid(`give 1 to ${maxChecks} --check options, got ${checks.length}`);
  }
  const prUrl = values["pr-url"];
  if (prUrl !== undefined && !/^https?:\/\//.test(prUrl)) {
    throw invalid("--pr-url must start with http:// or https://");
  }
  if (prUrl !== undefined && prUrl.length > PR_URL_LIMIT) {
    throw invalid(`--pr-url must be at most ${PR_URL_LIMIT} characters, got ${prUrl.length}`);
  }
  const testdiffBin = values["testdiff-bin"] ?? findTestdiff();
  if (values.base !== undefined) {
    if (values.base.trim() === "") {
      throw invalid("--base must not be blank");
    }
    requireText("the testdiff command", testdiffCommand(testdiffBin, values.base), COMMAND_LIMIT);
  }
  const { repo, title, base, screenshots } = values;
  return { url, repo, title, checks, base, screenshots, prUrl, testdiffBin };
}

/**
 * @param {string} bin
 * @param {string} base
 */
function testdiffCommand(bin, base) {
  return `${bin} --base ${base}`;
}

/** @param {string} directory */
function requireDirectory(directory) {
  if (!existsSync(directory) || !statSync(directory).isDirectory()) {
    throw invalid(`--screenshots is not a directory: ${directory}`);
  }
}

/**
 * Reads the images after the checks, because a check may make them, and
 * images read before could be stale evidence of an older run.
 * @param {string} directory
 * @returns {Screenshot[]}
 */
function collectScreenshots(directory) {
  requireDirectory(directory);
  const files = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .filter((entry) => SCREENSHOT_EXTENSION.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (files.length > MAX_SCREENSHOTS) {
    throw invalid(`send at most ${MAX_SCREENSHOTS} images, found ${files.length} in ${directory}`);
  }
  return files.map((name) => {
    if (name.length > SCREENSHOT_NAME_LIMIT) {
      throw invalid(`image names must be at most ${SCREENSHOT_NAME_LIMIT} characters: ${name}`);
    }
    const file = path.join(directory, name);
    if (statSync(file).size > SCREENSHOT_BYTES) {
      throw invalid(`images must be at most ${SCREENSHOT_BYTES} bytes: ${name}`);
    }
    return { name, bytes: readFileSync(file) };
  });
}

/** @param {string[]} args */
function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.error !== undefined) {
    throw result.error;
  }
  return { ok: result.status === 0, output: result.stdout.trim() };
}

/** @returns {Repository} */
function readRepository() {
  if (!git(["rev-parse", "--is-inside-work-tree"]).ok) {
    throw invalid("the current directory is not inside a git work tree");
  }
  const head = git(["rev-parse", "--verify", "-q", "HEAD"]);
  if (!head.ok) {
    throw invalid("the repository has no commit yet");
  }
  const branch = git(["symbolic-ref", "--short", "-q", "HEAD"]);
  if (!branch.ok) {
    throw invalid("HEAD is detached; check out a branch");
  }
  if (branch.output.length > NAME_LIMIT) {
    throw invalid(`the branch name must be at most ${NAME_LIMIT} characters`);
  }
  // Ignored files do not count. A failed `git status` prints nothing on stdout,
  // which must not read as a clean tree.
  const status = git(["status", "--porcelain"]);
  if (!status.ok) {
    throw invalid("git status failed, so the work tree cannot be checked");
  }
  if (status.output !== "") {
    throw invalid("the work tree has uncommitted changes; commit them first");
  }
  return { commitSha: head.output, branch: branch.output };
}

/** @param {URL} url */
async function probeBoard(url) {
  /** @type {Response} */
  let response;
  try {
    response = await fetch(new URL("/", url));
  } catch (error) {
    throw new Failure(1, `the board at ${url.origin} cannot be reached: ${causeOf(error)}`);
  }
  await response.body?.cancel();
  if (response.status < 200 || response.status > 299) {
    throw new Failure(1, `the board at ${url.origin} answered ${response.status} to GET /`);
  }
}

/**
 * `fetch` reports "fetch failed" and keeps the reason in `cause`.
 * @param {unknown} error
 */
function causeOf(error) {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause === undefined ? messageOf(error) : messageOf(cause);
}

/**
 * The last bytes of the text, at most `OUTPUT_TAIL_BYTES` as UTF-8, never
 * starting inside a character.
 * @param {string} text
 */
function cutTail(text) {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= OUTPUT_TAIL_BYTES) {
    return text;
  }
  let start = bytes.length - OUTPUT_TAIL_BYTES;
  // Skip UTF-8 continuation bytes (10xxxxxx).
  while (((bytes[start] ?? 0) & 0xc0) === 0x80) {
    start += 1;
  }
  return bytes.subarray(start).toString("utf8");
}

/**
 * Keeps only the last `RAW_TAIL_BYTES` of a stream of chunks.
 * @param {Buffer} tail
 * @param {Buffer} chunk
 */
function appendTail(tail, chunk) {
  const joined = Buffer.concat([tail, chunk]);
  return joined.length > RAW_TAIL_BYTES ? joined.subarray(joined.length - RAW_TAIL_BYTES) : joined;
}

/**
 * Runs one check through the shell with stderr merged into stdout, so the
 * output keeps its order. Stdin is closed, so a command that reads it ends.
 * @param {{ name: string, command: string }} check
 * @returns {Promise<Check>}
 */
function runCheck({ name, command }) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn("/bin/sh", ["-c", `exec 2>&1\n${command}`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let tail = Buffer.alloc(0);
    const collect = (/** @type {Buffer} */ chunk) => {
      tail = appendTail(tail, chunk);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        name,
        // A kill by a signal has no exit code and fails too.
        status: code === 0 ? "passed" : "failed",
        command,
        durationMs: Math.round(performance.now() - started),
        outputTail: cutTail(new TextDecoder("utf-8").decode(tail)),
      });
    });
  });
}

/**
 * @param {string} bin
 * @param {string} base
 * @returns {TestdiffResult}
 */
function runTestdiff(bin, base) {
  const started = performance.now();
  const result = spawnSync(bin, ["--base", base], {
    encoding: "utf8",
    maxBuffer: TESTDIFF_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
  /**
   * R7: a testdiff that cannot report is a failed check, not a report.
   * @param {string} outputTail
   * @returns {TestdiffResult}
   */
  const failed = (outputTail) => ({
    check: {
      name: "testdiff",
      status: "failed",
      command: testdiffCommand(bin, base),
      durationMs: Math.round(performance.now() - started),
      outputTail: cutTail(outputTail),
    },
  });
  if (result.error !== undefined) {
    return failed(`testdiff could not run: ${result.error.message}`);
  }
  if (result.status !== 0 && result.status !== 1) {
    return failed(
      result.stderr || result.stdout || `testdiff exited with ${result.status ?? result.signal}`,
    );
  }
  /** @type {unknown} */
  let report;
  /** @type {string} */
  let compact;
  try {
    report = JSON.parse(result.stdout);
    compact = JSON.stringify(report);
  } catch (error) {
    return failed(
      `testdiff printed output that is not JSON (${messageOf(error)}).\n${result.stderr}`,
    );
  }
  const problem = reportShapeProblem(report);
  if (problem !== undefined) {
    return failed(
      `testdiff printed JSON that is not a testdiff report: ${problem}.\n${result.stderr}`,
    );
  }
  const size = Buffer.byteLength(compact, "utf8");
  if (size > TESTDIFF_REPORT_BYTES) {
    return failed(
      `The testdiff report is ${size} bytes as compact JSON; the board accepts at most ${TESTDIFF_REPORT_BYTES}.`,
    );
  }
  return { report };
}

/** @param {Repository} before */
function recheckRepository(before) {
  /** @type {Repository} */
  let after;
  try {
    after = readRepository();
  } catch (error) {
    if (!(error instanceof Failure)) {
      throw error;
    }
    throw invalid(`${error.message} after the checks ran; nothing was sent`);
  }
  if (after.commitSha !== before.commitSha || after.branch !== before.branch) {
    throw invalid("HEAD or the branch changed while the checks ran; nothing was sent");
  }
}

/**
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function rejectionOf(response) {
  /** @type {unknown} */
  let body;
  try {
    body = await response.json();
  } catch {
    return `the board rejected the run with ${response.status}`;
  }
  const error = fieldOf(body, "error");
  const code = fieldOf(error, "code");
  const message = fieldOf(error, "message");
  const codeText = typeof code === "string" ? ` ${code}` : "";
  const messageText = typeof message === "string" ? `: ${message}` : "";
  return `the board rejected the run with ${response.status}${codeText}${messageText}`;
}

/**
 * @param {unknown} value
 * @param {string} name
 * @returns {unknown}
 */
function fieldOf(value, name) {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

/**
 * The shape the board requires of a report (DESIGN section 4), so a report of
 * another shape becomes a failed check (R7) instead of losing the whole run.
 * Whether `head.commit` is this commit (R6) is left to the board.
 * @param {unknown} report
 * @returns {string | undefined} What is wrong, or `undefined`.
 */
function reportShapeProblem(report) {
  if (typeof report !== "object" || report === null || Array.isArray(report)) {
    return "it is not an object";
  }
  if (fieldOf(report, "schemaVersion") !== 1) {
    return "schemaVersion is not 1";
  }
  if (typeof fieldOf(fieldOf(report, "head"), "commit") !== "string") {
    return "head.commit is not a string";
  }
  if (!Array.isArray(fieldOf(report, "findings"))) {
    return "findings is not an array";
  }
  if (!Array.isArray(fieldOf(report, "allowed"))) {
    return "allowed is not an array";
  }
  return undefined;
}

/**
 * @param {URL} url
 * @param {Record<string, unknown>} run
 * @param {Screenshot[]} screenshots
 * @returns {Promise<URL>} The absolute URL of the run page.
 */
async function upload(url, run, screenshots) {
  const form = new FormData();
  form.append("run", JSON.stringify(run));
  for (const screenshot of screenshots) {
    form.append("screenshot", new Blob([screenshot.bytes]), screenshot.name);
  }
  /** @type {Response} */
  let response;
  try {
    response = await fetch(new URL("/api/runs", url), { method: "POST", body: form });
  } catch (error) {
    throw new Failure(1, `the board at ${url.origin} cannot be reached: ${causeOf(error)}`);
  }
  if (response.status !== 201) {
    throw new Failure(1, await rejectionOf(response));
  }
  const created = /** @type {{ url: string }} */ (await response.json());
  return new URL(created.url, url);
}

/**
 * @param {unknown} report
 * @param {string} name
 */
function countOf(report, name) {
  const value = fieldOf(report, name);
  return Array.isArray(value) ? value.length : 0;
}

/**
 * @param {Check[]} checks
 * @param {Options} options
 * @param {TestdiffResult | undefined} testdiff
 * @param {number} screenshotCount
 * @param {URL} runUrl
 */
function summary(checks, options, testdiff, screenshotCount, runUrl) {
  const passed = checks.filter((check) => check.status === "passed").length;
  let testdiffLine = "testdiff: not run";
  if (testdiff !== undefined && "report" in testdiff) {
    const { report } = testdiff;
    testdiffLine = `testdiff: ${countOf(report, "findings")} findings, ${countOf(report, "allowed")} allowed`;
  } else if (options.base !== undefined) {
    testdiffLine = "testdiff: failed, see the testdiff check";
  }
  return [
    `checks: ${passed} passed, ${checks.length - passed} failed`,
    testdiffLine,
    `screenshots: ${screenshotCount}`,
    runUrl.href,
  ].join("\n");
}

/**
 * @param {string | undefined} directory
 * @returns {Screenshot[]}
 */
function readScreenshotsAfterChecks(directory) {
  if (directory === undefined) {
    return [];
  }
  try {
    return collectScreenshots(directory);
  } catch (error) {
    if (!(error instanceof Failure)) {
      throw error;
    }
    throw invalid(`${error.message} after the checks ran; nothing was sent`);
  }
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.screenshots !== undefined) {
    requireDirectory(options.screenshots);
  }
  const repository = readRepository();
  await probeBoard(options.url);
  /** @type {Check[]} */
  const checks = [];
  for (const check of options.checks) {
    checks.push(await runCheck(check));
  }
  const testdiff =
    options.base === undefined ? undefined : runTestdiff(options.testdiffBin, options.base);
  if (testdiff !== undefined && "check" in testdiff) {
    checks.push(testdiff.check);
  }
  recheckRepository(repository);
  const screenshots = readScreenshotsAfterChecks(options.screenshots);
  const run = {
    repo: options.repo,
    branch: repository.branch,
    commitSha: repository.commitSha,
    title: options.title,
    ...(options.prUrl !== undefined && { prUrl: options.prUrl }),
    checks,
    ...(testdiff !== undefined && "report" in testdiff && { testdiff: testdiff.report }),
  };
  const runUrl = await upload(options.url, run, screenshots);
  process.stdout.write(`${summary(checks, options, testdiff, screenshots.length, runUrl)}\n`);
}

main().catch((/** @type {unknown} */ error) => {
  const exitCode = error instanceof Failure ? error.exitCode : 1;
  const message =
    error instanceof Failure ? error.message : `unexpected error: ${messageOf(error)}`;
  // Exactly one line, whatever the message holds.
  process.stderr.write(`submit-run: ${message.replace(/\s*\n\s*/g, " ")}\n`);
  process.exitCode = exitCode;
});
