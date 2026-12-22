import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const SCRIPT = path.resolve("scripts", "submit-run.mjs");
// The temporary repositories have no node_modules of their own.
const TESTDIFF_BIN = path.resolve("node_modules", ".bin", "testdiff");
const NO_RUNS_MESSAGE = "No runs match these filters.";
const NO_REPORT_MESSAGE = "No testdiff report was submitted with this run.";
const RUN_URL = /^http:\/\/127\.0\.0\.1:\d+\/runs\/[0-9a-f-]{36}$/;
// Proves that no check ran: the folder is ignored, so the marker leaves the tree clean.
const MARKER_CHECK = "touch=touch shots/ran";

// A valid 1x1 PNG.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const BASE_TEST = `import { expect, test } from "vitest";
test("one", () => { expect(1).toBe(1); });
test("two", () => { expect(2).toBe(2); });
`;
const HEAD_TEST = `import { expect, test } from "vitest";
test("one", () => { expect(1).toBe(1); });
`;

type ScriptResult = {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

const temporaryDirectories: string[] = [];

test.afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function boardUrl(baseURL: string | undefined): string {
  if (baseURL === undefined) {
    throw new Error("The Playwright config sets no baseURL.");
  }
  return baseURL;
}

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "proofboard-submit-"));
  temporaryDirectories.push(directory);
  return directory;
}

/** CI has no git configuration, so the author is given on each commit. */
function git(directory: string, args: readonly string[]): string {
  const identity = ["-c", "user.name=Proof Board Test", "-c", "user.email=test@example.invalid"];
  return execFileSync("git", [...identity, "-c", "commit.gpgsign=false", ...args], {
    cwd: directory,
    encoding: "utf8",
  }).trim();
}

/**
 * A repository whose HEAD deletes one test since the tag `base`, so the real
 * testdiff reports exactly one `test-deleted` finding.
 */
function makeRepository(): string {
  const directory = temporaryDirectory();
  git(directory, ["init", "-q", "-b", "main"]);
  writeFileSync(path.join(directory, ".gitignore"), "shots/\n");
  writeFileSync(path.join(directory, "a.test.ts"), BASE_TEST);
  git(directory, ["add", "-A"]);
  git(directory, ["commit", "-q", "-m", "base"]);
  git(directory, ["tag", "base"]);
  writeFileSync(path.join(directory, "a.test.ts"), HEAD_TEST);
  git(directory, ["commit", "-q", "-a", "-m", "head"]);
  mkdirSync(path.join(directory, "shots"));
  return directory;
}

/** Commits an executable file, so the tree stays clean. Returns its absolute path. */
function commitExecutable(directory: string, name: string, source: string): string {
  const file = path.join(directory, name);
  writeFileSync(file, source, { mode: 0o755 });
  git(directory, ["add", name]);
  git(directory, ["commit", "-q", "-m", `add ${name}`]);
  return file;
}

/** A fake testdiff that prints a report of `count` findings for `commit` (HEAD by default). */
function fakeTestdiffSource(count: number, indent: number, commit?: string): string {
  const commitSource =
    commit === undefined
      ? `execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()`
      : JSON.stringify(commit);
  return `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
const commit = ${commitSource};
const findings = Array.from({ length: ${count} }, (_, index) => ({ kind: "file-deleted", path: \`f\${index}.ts\` }));
process.stdout.write(JSON.stringify({ schemaVersion: 1, head: { commit }, findings, allowed: [] }, null, ${indent}));
process.exitCode = 1;
`;
}

/** The report the fake prints, built here only to measure it. */
function fakeReport(count: number): Record<string, unknown> {
  const findings = Array.from({ length: count }, (_, index) => ({
    kind: "file-deleted",
    path: `f${index}.ts`,
  }));
  return { schemaVersion: 1, head: { commit: "a".repeat(40) }, findings, allowed: [] };
}

/**
 * The environment of the script and of the checks it runs, without `NO_COLOR`
 * and `FORCE_COLOR`: when both are set, Node prints a warning on stderr in
 * every process, and the outputs the tests compare change. Node leaves out
 * a variable whose value is `undefined`.
 */
const SCRIPT_ENV = { ...process.env, NO_COLOR: undefined, FORCE_COLOR: undefined };

/** Async, so a fake board served from this process can still answer. */
function runScript(directory: string, args: readonly string[]): Promise<ScriptResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      cwd: directory,
      env: SCRIPT_ENV,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function runArguments(url: string, repo: string, title = "Submitted run"): string[] {
  return ["--url", url, "--repo", repo, "--title", title];
}

function checkArguments(...checks: readonly string[]): string[] {
  return checks.flatMap((check) => ["--check", check]);
}

/** Exactly four lines; returns them. */
function expectSent(result: ScriptResult): string[] {
  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  const lines = result.stdout.split("\n");
  expect(lines).toHaveLength(5);
  expect(lines[3]).toMatch(RUN_URL);
  expect(lines[4]).toBe("");
  return lines.slice(0, 4);
}

function expectFailure(result: ScriptResult, code: number): void {
  expect(result.code).toBe(code);
  expect(result.stdout).toBe("");
  expect(result.stderr).toMatch(/^submit-run: [^\n]+\n$/);
}

async function expectNothingListed(page: Page, repo: string): Promise<void> {
  await page.goto(`/?repo=${encodeURIComponent(repo)}&status=all`);
  await expect(page.getByText(NO_RUNS_MESSAGE)).toBeVisible();
}

function checkOutputs(page: Page): Promise<(string | null)[]> {
  return page
    .locator("li.check details pre")
    .evaluateAll((elements) => elements.map((element) => element.textContent));
}

/** A port that nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("sends checks, the testdiff report and the images of a clean branch", async ({
  page,
  baseURL,
}) => {
  const directory = makeRepository();
  writeFileSync(path.join(directory, "shots", "b.PNG"), PNG_1X1);
  writeFileSync(path.join(directory, "shots", ".DS_Store"), "not an image");
  writeFileSync(path.join(directory, "shots", "notes.txt"), "not an image");
  writeFileSync(path.join(directory, "shots", "._b.png"), "not an image");
  const prUrl = "https://github.com/example/repo/pull/1";

  const result = await runScript(directory, [
    ...runArguments(boardUrl(baseURL), "e2e-submit-clean"),
    ...["--pr-url", prUrl, "--base", "base", "--testdiff-bin", TESTDIFF_BIN],
    ...["--screenshots", "shots"],
    ...checkArguments(
      "order=echo out1; echo err1 >&2; echo out2; echo err2 >&2",
      "exit=exit 3",
      "killed=kill -9 $$",
      // Ends only because stdin is closed.
      "stdin=cat",
      // The images are read after the checks, so one a check makes is sent.
      `image=node -e "require('node:fs').writeFileSync('shots/c.png', Buffer.from('${PNG_1X1.toString("base64")}', 'base64'))"`,
    ),
  ]);

  const lines = expectSent(result);
  expect(lines.slice(0, 3)).toEqual([
    "checks: 3 passed, 2 failed",
    "testdiff: 1 findings, 0 allowed",
    "screenshots: 2",
  ]);
  await page.goto(lines[3] ?? "");
  await expect(page.locator("dl.run-facts code")).toHaveText(git(directory, ["rev-parse", "HEAD"]));
  await expect(page.locator("dl.run-facts dd").nth(1)).toHaveText("main");
  await expect(page.getByRole("link", { name: prUrl })).toHaveAttribute("href", prUrl);
  await expect(page.locator("li.check h3")).toHaveText([
    "order",
    "exit",
    "killed",
    "stdin",
    "image",
  ]);
  await expect(page.locator("li.check > p > span")).toHaveText([
    "passed",
    "failed",
    "failed",
    "passed",
    "passed",
  ]);
  expect((await checkOutputs(page))[0]).toBe("out1\nerr1\nout2\nerr2\n");
  await expect(page.locator("figcaption")).toHaveText(["b.PNG", "c.png"]);
});

test("cuts each output to 65536 UTF-8 bytes after decoding, never inside a character", async ({
  page,
  baseURL,
}) => {
  const directory = makeRepository();

  const result = await runScript(directory, [
    ...runArguments(boardUrl(baseURL), "e2e-submit-outputs"),
    ...checkArguments(
      `big=node -e "process.stdout.write('x'.repeat(5000000) + '\\u010d')"`,
      `invalid=node -e "process.stdout.write(Buffer.alloc(70000, 255))"`,
      `emoji=node -e "process.stdout.write('a' + 'x'.repeat(70000) + '\\u{1F600}')"`,
      `euro=node -e "process.stdout.write('\\u20ac'.repeat(30000))"`,
    ),
  ]);

  const lines = expectSent(result);
  expect(lines[0]).toBe("checks: 4 passed, 0 failed");
  await page.goto(lines[3] ?? "");
  const outputs = (await checkOutputs(page)).map((output) => output ?? "");
  expect(outputs).toHaveLength(4);
  // The longest tail that starts on a character boundary: 65536 bytes, or 65535
  // when the text is made of 3-byte characters (U+FFFD and €).
  expect(outputs.map((output) => Buffer.byteLength(output, "utf8"))).toEqual([
    65536, 65535, 65536, 65535,
  ]);
  const [big, invalid, emoji, euro] = outputs;
  expect(big?.endsWith("xč")).toBe(true);
  expect(invalid).toMatch(/^\uFFFD+$/);
  expect(emoji?.endsWith("x😀")).toBe(true);
  expect(euro).toMatch(/^€+$/);
});

test("sends a testdiff report printed over 1 MB that is under 1 MB compact", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const printed = Buffer.byteLength(JSON.stringify(fakeReport(9000), null, 8));
  const compact = Buffer.byteLength(JSON.stringify(fakeReport(9000)));
  expect(printed).toBeGreaterThan(1048576);
  expect(compact).toBeLessThan(1048576);
  const directory = makeRepository();
  const fake = commitExecutable(directory, "fake-testdiff.mjs", fakeTestdiffSource(9000, 8));

  const result = await runScript(directory, [
    ...runArguments(boardUrl(baseURL), "e2e-submit-large-report"),
    ...["--base", "base", "--testdiff-bin", fake],
    ...checkArguments("unit=true"),
  ]);

  const lines = expectSent(result);
  expect(lines[1]).toBe("testdiff: 9000 findings, 0 allowed");
  await page.goto(lines[3] ?? "");
  await expect(
    page.getByText("testdiff reported 9000 findings and 0 allowed entries."),
  ).toBeVisible();
});

test("turns a testdiff that cannot report into a failed check", async ({ page, baseURL }) => {
  test.setTimeout(60_000);
  const url = boardUrl(baseURL);
  const directory = makeRepository();
  const notJson = commitExecutable(
    directory,
    "not-json.mjs",
    `#!/usr/bin/env node\nprocess.stdout.write("not json");\n`,
  );
  const tooLarge = commitExecutable(directory, "too-large.mjs", fakeTestdiffSource(30000, 0));
  const nullReport = commitExecutable(
    directory,
    "null-report.mjs",
    `#!/usr/bin/env node\nprocess.stdout.write("null");\n`,
  );
  const nextVersion = commitExecutable(
    directory,
    "next-version.mjs",
    `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ schemaVersion: 2, head: { commit: "x" }, findings: [], allowed: [] }));\n`,
  );
  const stdoutOnly = commitExecutable(
    directory,
    "stdout-only.mjs",
    `#!/usr/bin/env node\nprocess.stdout.write("broken on stdout");\nprocess.exitCode = 2;\n`,
  );
  const cases = [
    { repo: "e2e-submit-testdiff-ref", base: "no-such-ref", bin: TESTDIFF_BIN, says: "bad-ref" },
    {
      repo: "e2e-submit-testdiff-missing",
      base: "base",
      bin: path.join(directory, "no-such-testdiff"),
      says: "testdiff could not run: ",
    },
    { repo: "e2e-submit-testdiff-not-json", base: "base", bin: notJson, says: "not JSON" },
    { repo: "e2e-submit-testdiff-too-large", base: "base", bin: tooLarge, says: "1048576" },
    {
      repo: "e2e-submit-testdiff-null",
      base: "base",
      bin: nullReport,
      says: "it is not an object",
    },
    {
      repo: "e2e-submit-testdiff-next-version",
      base: "base",
      bin: nextVersion,
      says: "schemaVersion is not 1",
    },
    {
      repo: "e2e-submit-testdiff-stdout-only",
      base: "base",
      bin: stdoutOnly,
      says: "broken on stdout",
    },
  ];

  for (const { repo, base, bin, says } of cases) {
    const result = await runScript(directory, [
      ...runArguments(url, repo),
      ...["--base", base, "--testdiff-bin", bin],
      ...checkArguments("unit=true"),
    ]);

    const lines = expectSent(result);
    expect(lines.slice(0, 3)).toEqual([
      "checks: 1 passed, 1 failed",
      "testdiff: failed, see the testdiff check",
      "screenshots: 0",
    ]);
    await page.goto(lines[3] ?? "");
    await expect(page.locator("li.check h3")).toHaveText(["unit", "testdiff"]);
    const outputs = await checkOutputs(page);
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toContain(says);
    await expect(page.getByText(NO_REPORT_MESSAGE)).toBeVisible();
  }
});

test("refuses invalid arguments before any check runs", async ({ page, baseURL }) => {
  const url = boardUrl(baseURL);
  const directory = makeRepository();
  const fiftyChecks = Array.from({ length: 49 }, (_, index) => `c${index}=true`);
  const cases: { readonly repo: string; readonly args: readonly string[] }[] = [
    // The last --title wins.
    { repo: "e2e-submit-early-title", args: ["--title", "t".repeat(201)] },
    { repo: "e2e-submit-early-folder", args: ["--screenshots", "shots/missing"] },
    { repo: "e2e-submit-early-check", args: ["--check", "no separator"] },
    { repo: "e2e-submit-early-option", args: ["--no-such-option", "x"] },
    {
      repo: "e2e-submit-early-count",
      args: ["--base", "base", "--testdiff-bin", TESTDIFF_BIN, ...checkArguments(...fiftyChecks)],
    },
  ];

  for (const { repo, args } of cases) {
    const result = await runScript(directory, [
      ...runArguments(url, repo),
      ...args,
      ...checkArguments(MARKER_CHECK),
    ]);

    expectFailure(result, 2);
    expect(existsSync(path.join(directory, "shots", "ran"))).toBe(false);
    await expectNothingListed(page, repo);
  }
});

test("refuses more than 20 images after the checks and sends nothing", async ({
  page,
  baseURL,
}) => {
  const directory = makeRepository();
  for (let index = 0; index < 21; index += 1) {
    writeFileSync(path.join(directory, "shots", `${String(index).padStart(2, "0")}.png`), PNG_1X1);
  }

  const result = await runScript(directory, [
    ...runArguments(boardUrl(baseURL), "e2e-submit-many-images"),
    ...["--screenshots", "shots"],
    ...checkArguments("unit=true"),
  ]);

  expectFailure(result, 2);
  expect(result.stderr).toContain("nothing was sent");
  await expectNothingListed(page, "e2e-submit-many-images");
});

test("refuses a repository that is not clean, on a branch, or a repository at all", async ({
  page,
  baseURL,
}) => {
  const url = boardUrl(baseURL);
  const dirty = makeRepository();
  writeFileSync(path.join(dirty, "a.test.ts"), BASE_TEST);
  const detached = makeRepository();
  git(detached, ["checkout", "-q", "--detach"]);
  // HEAD and the branch still read, but `git status` fails and prints nothing on stdout.
  const brokenIndex = makeRepository();
  writeFileSync(path.join(brokenIndex, ".git", "index"), "not an index");
  // `marker`: a check that must not run; `afterChecks`: refused by the re-check.
  const cases = [
    { repo: "e2e-submit-repo-dirty", directory: dirty, check: MARKER_CHECK, afterChecks: false },
    {
      repo: "e2e-submit-repo-detached",
      directory: detached,
      check: MARKER_CHECK,
      afterChecks: false,
    },
    {
      repo: "e2e-submit-repo-broken-index",
      directory: brokenIndex,
      check: MARKER_CHECK,
      afterChecks: false,
    },
    {
      repo: "e2e-submit-repo-writes",
      directory: makeRepository(),
      check: "writes=touch seen.txt",
      afterChecks: true,
    },
    {
      repo: "e2e-submit-repo-commits",
      directory: makeRepository(),
      check:
        "commits=git -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m extra",
      afterChecks: true,
    },
    {
      repo: "e2e-submit-repo-none",
      directory: temporaryDirectory(),
      check: "touch=mkdir shots && touch shots/ran",
      afterChecks: false,
    },
  ];

  for (const { repo, directory, check, afterChecks } of cases) {
    const result = await runScript(directory, [
      ...runArguments(url, repo),
      ...checkArguments(check),
    ]);

    expectFailure(result, 2);
    if (afterChecks) {
      expect(result.stderr).toContain("nothing was sent");
    } else {
      expect(existsSync(path.join(directory, "shots", "ran"))).toBe(false);
    }
    await expectNothingListed(page, repo);
  }
});

test("exits 1 when the board cannot be reached, fails the probe or rejects the run", async ({
  page,
  baseURL,
}) => {
  const directory = makeRepository();
  const marker = path.join(directory, "shots", "ran");

  const closed = await runScript(directory, [
    ...runArguments(`http://127.0.0.1:${await closedPort()}`, "e2e-submit-board-closed"),
    ...checkArguments(MARKER_CHECK),
  ]);
  expectFailure(closed, 1);
  expect(existsSync(marker)).toBe(false);

  const failing = createServer((_request, response) => {
    response.statusCode = 500;
    response.end();
  });
  try {
    const failed = await runScript(directory, [
      ...runArguments(await listen(failing), "e2e-submit-board-500"),
      ...checkArguments(MARKER_CHECK),
    ]);
    expectFailure(failed, 1);
    expect(failed.stderr).toContain("500");
    expect(existsSync(marker)).toBe(false);
  } finally {
    failing.close();
  }

  const otherCommit = commitExecutable(
    directory,
    "other-commit.mjs",
    fakeTestdiffSource(0, 0, "0".repeat(40)),
  );
  const rejected = await runScript(directory, [
    ...runArguments(boardUrl(baseURL), "e2e-submit-board-400"),
    ...["--base", "base", "--testdiff-bin", otherCommit],
    ...checkArguments("unit=true"),
  ]);
  expectFailure(rejected, 1);
  expect(rejected.stderr).toContain("400 invalid_run: testdiff.head.commit");
  await expectNothingListed(page, "e2e-submit-board-400");
});

test("sends 50 checks without --base and 49 with it", async ({ baseURL }) => {
  const url = boardUrl(baseURL);
  const directory = makeRepository();
  const checks = (count: number): string[] =>
    checkArguments(...Array.from({ length: count }, (_, index) => `c${index}=true`));

  const without = await runScript(directory, [
    ...runArguments(url, "e2e-submit-fifty"),
    ...checks(50),
  ]);
  const withBase = await runScript(directory, [
    ...runArguments(url, "e2e-submit-forty-nine"),
    ...["--base", "base", "--testdiff-bin", TESTDIFF_BIN],
    ...checks(49),
  ]);

  expect(expectSent(without)[0]).toBe("checks: 50 passed, 0 failed");
  expect(expectSent(withBase)[0]).toBe("checks: 49 passed, 0 failed");
});
