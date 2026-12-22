import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";

const SCRIPT = path.resolve("scripts", "submit-run.mjs");
// The temporary repository has no node_modules of its own.
const TESTDIFF_BIN = path.resolve("node_modules", ".bin", "testdiff");
const REPO = "e2e-flow";
// A run of a second repo, so the list has a row the repo filter must hide.
const OTHER_REPO = "e2e-flow-other";
const TITLE = "Flow run from the verifier script";
const OTHER_TITLE = "Flow: second repository";
const NOTE = "The unit failure and the deleted test are expected here.";

// A valid 1x1 PNG.
const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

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

let repositoryDirectory: string | undefined;

test.afterEach(() => {
  if (repositoryDirectory !== undefined) {
    rmSync(repositoryDirectory, { recursive: true, force: true });
    repositoryDirectory = undefined;
  }
});

/** CI has no git configuration, so the author is given on each commit. */
function git(directory: string, args: readonly string[]): string {
  const identity = ["-c", "user.name=Proof Board Test", "-c", "user.email=test@example.invalid"];
  return execFileSync("git", [...identity, "-c", "commit.gpgsign=false", ...args], {
    cwd: directory,
    encoding: "utf8",
  }).trim();
}

/**
 * A repository on `feat/flow` whose HEAD deletes one test since the tag `base`,
 * so the real testdiff reports exactly one `test-deleted` finding.
 */
function makeRepository(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "proofboard-flow-"));
  repositoryDirectory = directory;
  git(directory, ["init", "-q", "-b", "feat/flow"]);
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

/**
 * The environment of the script and of the checks it runs, without `NO_COLOR`
 * and `FORCE_COLOR`: when both are set, Node prints a warning on stderr in
 * every process, and the outputs the tests compare change. Node leaves out
 * a variable whose value is `undefined`.
 */
const SCRIPT_ENV = { ...process.env, NO_COLOR: undefined, FORCE_COLOR: undefined };

/** Async, so the test process stays responsive while the script runs. */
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

/** Exactly four lines; returns them. */
function expectSent(result: ScriptResult): string[] {
  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  const lines = result.stdout.split("\n");
  expect(lines).toHaveLength(5);
  expect(lines[4]).toBe("");
  return lines.slice(0, 4);
}

/** Sends the run under test and a pending run of another repo. */
async function submitBothRuns(directory: string, url: string): Promise<void> {
  const writeImage = `node -e "require('node:fs').writeFileSync('shots/home.png', Buffer.from('${PNG_1X1_BASE64}', 'base64'))"`;
  const flow = await runScript(directory, [
    ...["--url", url, "--repo", REPO, "--title", TITLE],
    ...["--base", "base", "--testdiff-bin", TESTDIFF_BIN, "--screenshots", "shots"],
    ...["--check", `screenshot=${writeImage}`, "--check", "unit=echo 1 failed; exit 1"],
  ]);
  expect(expectSent(flow).slice(0, 3)).toEqual([
    "checks: 1 passed, 1 failed",
    "testdiff: 1 findings, 0 allowed",
    "screenshots: 1",
  ]);

  const other = await runScript(directory, [
    ...["--url", url, "--repo", OTHER_REPO, "--title", OTHER_TITLE, "--check", "unit=true"],
  ]);
  expectSent(other);
}

function runRows(page: Page): Locator {
  return page.locator("tbody tr");
}

function rowOf(page: Page, title: string): Locator {
  return runRows(page).filter({ has: page.getByRole("cell", { name: title, exact: true }) });
}

function decisionFacts(page: Page): Locator {
  return page.locator("dl", { has: page.locator("dt", { hasText: /^Decided$/ }) });
}

function runStatus(page: Page): Locator {
  return page
    .locator(".run-facts dt", { hasText: /^Status$/ })
    .locator("xpath=following-sibling::dd[1]");
}

async function expectRunPage(page: Page, headSha: string): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITLE);
  await expect(page.locator("dl.run-facts code")).toHaveText(headSha);
  await expect(page.locator("li.check h3")).toHaveText(["screenshot", "unit"]);
  await expect(page.getByText("testdiff reported 1 finding and 0 allowed entries.")).toBeVisible();
  await expect(page.locator("h4")).toHaveText(["test-deleted"]);
  await expect(page.locator("figcaption")).toHaveText(["home.png"]);
  const image = page.locator("ul.screenshots img");
  await image.scrollIntoViewIfNeeded();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBe(1);
}

test("a run sent by the script is filtered, read, approved and listed as decided", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  if (baseURL === undefined) {
    throw new Error("The Playwright config sets no baseURL.");
  }
  const directory = makeRepository();
  const headSha = git(directory, ["rev-parse", "HEAD"]);
  await submitBothRuns(directory, baseURL);
  const repo = page.getByLabel("Repo");
  const status = page.getByLabel("Status");
  const apply = page.getByRole("button", { name: "Apply" });

  await page.goto("/");
  await expect(status).toHaveValue("pending");
  await expect(rowOf(page, TITLE).getByRole("cell").last()).toHaveText("pending");
  await expect(rowOf(page, OTHER_TITLE).getByRole("cell").last()).toHaveText("pending");
  await repo.selectOption(REPO);
  await apply.click();
  await expect(page).toHaveURL(/[?&]repo=e2e-flow(&|$)/);
  await expect(runRows(page)).toHaveCount(1);
  await expect(runRows(page).getByRole("cell").nth(2)).toHaveText(headSha.slice(0, 7));

  await page.getByRole("link", { name: TITLE }).click();
  await expectRunPage(page, headSha);

  await page.getByLabel("Note").fill(NOTE);
  await page.locator("form.decision-form").getByRole("button", { name: "Approve" }).click();
  await expect(runStatus(page)).toHaveText("approved override");
  await expect(decisionFacts(page).locator("pre")).toHaveText(NOTE);

  await page.getByRole("link", { name: "All runs" }).click();
  await expect(status).toHaveValue("pending");
  await expect(rowOf(page, OTHER_TITLE)).toHaveCount(1);
  await expect(rowOf(page, TITLE)).toHaveCount(0);
  await repo.selectOption(REPO);
  await status.selectOption({ label: "Approved" });
  await apply.click();
  await expect(runRows(page)).toHaveCount(1);
  await expect(runRows(page).getByRole("cell").nth(3)).toHaveText(TITLE);
  await expect(runRows(page).getByRole("cell").last()).toHaveText("approved override");
});
