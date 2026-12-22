import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";

const NO_RUNS_MESSAGE = "No runs match these filters.";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

type Submission = {
  readonly repo: string;
  readonly branch: string;
  readonly title: string;
  /** One hexadecimal digit, repeated into a full commit SHA. */
  readonly shaDigit: string;
  readonly checks?: readonly ("passed" | "failed" | "skipped")[];
  readonly testdiff?: {
    readonly findings: readonly unknown[];
    readonly allowed: readonly unknown[];
  };
  /** The number of PNG screenshots to send. */
  readonly screenshots?: number;
};

/** Data reaches the board only through the real ingest endpoint. */
async function submitRun(request: APIRequestContext, submission: Submission): Promise<void> {
  const commitSha = submission.shaDigit.repeat(40);
  const run = {
    repo: submission.repo,
    branch: submission.branch,
    commitSha,
    title: submission.title,
    checks: (submission.checks ?? ["passed"]).map((status, index) => ({
      name: `check ${index}`,
      status,
      command: "npm test",
    })),
    testdiff: submission.testdiff && {
      schemaVersion: 1,
      head: { commit: commitSha },
      ...submission.testdiff,
    },
  };
  const form = new FormData();
  form.append("run", JSON.stringify(run));
  for (let index = 0; index < (submission.screenshots ?? 0); index += 1) {
    const image = new Uint8Array([...PNG_SIGNATURE, index]);
    form.append("screenshot", new File([image], `shot-${index}.png`, { type: "image/png" }));
  }
  const response = await request.post("/api/runs", { multipart: form });
  expect(response.status()).toBe(201);
}

function runRows(page: Page): Locator {
  return page.locator("tbody tr");
}

// testdiff-allow: the list gained the Screenshots column
test("lists runs submitted after the build, newest first", async ({ page, request }) => {
  await submitRun(request, {
    repo: "e2e-order",
    branch: "feat/first",
    title: "First run",
    shaDigit: "a",
  });
  await submitRun(request, {
    repo: "e2e-order",
    branch: "feat/second",
    title: "Second run",
    shaDigit: "b",
  });

  await page.goto("/");

  await expect(page.getByRole("columnheader")).toHaveText([
    "Repo",
    "Branch",
    "SHA",
    "Title",
    "Failed checks",
    "Findings",
    "Allowed",
    "Screenshots",
    "Status",
  ]);
  await expect(runRows(page).nth(0).getByRole("cell")).toHaveText([
    "e2e-order",
    "feat/second",
    "bbbbbbb",
    "Second run",
    "0",
    "—",
    "—",
    "0",
    "pending",
  ]);
  await expect(runRows(page).nth(1).getByRole("cell")).toHaveText([
    "e2e-order",
    "feat/first",
    "aaaaaaa",
    "First run",
    "0",
    "—",
    "—",
    "0",
    "pending",
  ]);
});

test("labels the older pending run of a branch as superseded, not the newest", async ({
  page,
  request,
}) => {
  const branch = { repo: "e2e-retry", branch: "feat/retry" };
  await submitRun(request, { ...branch, title: "First attempt", shaDigit: "1" });
  await submitRun(request, { ...branch, title: "Second attempt", shaDigit: "2" });

  await page.goto("/?repo=e2e-retry");

  await expect(runRows(page)).toHaveCount(2);
  const newest = runRows(page).nth(0);
  const older = runRows(page).nth(1);
  await expect(newest.getByRole("cell").nth(3)).toHaveText("Second attempt");
  await expect(newest.getByRole("cell").nth(8)).toHaveText("pending");
  await expect(newest.getByText("superseded", { exact: true })).toHaveCount(0);
  await expect(older.getByRole("cell").nth(3)).toHaveText("First attempt");
  await expect(older.getByRole("cell").nth(8)).toHaveText("pending superseded");
  await expect(older.getByText("superseded", { exact: true })).toBeVisible();
});

test("counts the failed checks of each run", async ({ page, request }) => {
  await submitRun(request, {
    repo: "e2e-checks",
    branch: "feat/green",
    title: "All green",
    shaDigit: "3",
    checks: ["passed", "skipped"],
  });
  await submitRun(request, {
    repo: "e2e-checks",
    branch: "feat/red",
    title: "Two red",
    shaDigit: "4",
    checks: ["failed", "passed", "failed", "skipped"],
  });

  await page.goto("/?repo=e2e-checks");

  await expect(runRows(page)).toHaveCount(2);
  await expect(runRows(page).nth(0).getByRole("cell")).toContainText(["Two red", "2"]);
  await expect(runRows(page).nth(1).getByRole("cell")).toContainText(["All green", "0"]);
});

test("shows testdiff counts, and a dash when no report was submitted", async ({
  page,
  request,
}) => {
  const branch = { repo: "e2e-testdiff", title: "Run" };
  await submitRun(request, { ...branch, branch: "feat/none", shaDigit: "c" });
  await submitRun(request, {
    ...branch,
    branch: "feat/empty",
    shaDigit: "d",
    testdiff: { findings: [], allowed: [] },
  });
  await submitRun(request, {
    ...branch,
    branch: "feat/some",
    shaDigit: "e",
    testdiff: {
      findings: [{ kind: "test-deleted" }, { kind: "literal-changed" }],
      allowed: [{ finding: { kind: "file-deleted" }, reason: "moved" }],
    },
  });

  await page.goto("/?repo=e2e-testdiff");

  await expect(runRows(page)).toHaveCount(3);
  const some = runRows(page).nth(0).getByRole("cell");
  const empty = runRows(page).nth(1).getByRole("cell");
  const none = runRows(page).nth(2).getByRole("cell");
  await expect(some.nth(1)).toHaveText("feat/some");
  await expect(some.nth(5)).toHaveText("2");
  await expect(some.nth(5)).toHaveClass(/\bfailed\b/);
  await expect(some.nth(6)).toHaveText("1");
  await expect(some.nth(6)).not.toHaveClass(/\bfailed\b/);
  await expect(empty.nth(1)).toHaveText("feat/empty");
  await expect(empty.nth(5)).toHaveText("0");
  await expect(empty.nth(6)).toHaveText("0");
  await expect(none.nth(1)).toHaveText("feat/none");
  await expect(none.nth(5)).toHaveText("—");
  await expect(none.nth(6)).toHaveText("—");
  await expect(none.nth(5)).toHaveAttribute(
    "title",
    "No testdiff report was submitted with this run",
  );
});

test("counts the screenshots of each run, including 0", async ({ page, request }) => {
  const branch = { repo: "e2e-screenshots", title: "Run" };
  await submitRun(request, { ...branch, branch: "feat/none", shaDigit: "f" });
  await submitRun(request, { ...branch, branch: "feat/two", shaDigit: "0", screenshots: 2 });

  await page.goto("/?repo=e2e-screenshots");

  await expect(runRows(page)).toHaveCount(2);
  const two = runRows(page).nth(0).getByRole("cell");
  const none = runRows(page).nth(1).getByRole("cell");
  await expect(two.nth(1)).toHaveText("feat/two");
  await expect(two.nth(7)).toHaveText("2");
  await expect(two.nth(7)).toHaveClass("count");
  await expect(none.nth(1)).toHaveText("feat/none");
  await expect(none.nth(7)).toHaveText("0");
});

test("filters by repo and status and keeps both selected", async ({ page, request }) => {
  await submitRun(request, {
    repo: "e2e-filter-a",
    branch: "main",
    title: "Run of A",
    shaDigit: "5",
  });
  await submitRun(request, {
    repo: "e2e-filter-b",
    branch: "main",
    title: "Run of B",
    shaDigit: "6",
  });
  const repo = page.getByLabel("Repo");
  const status = page.getByLabel("Status");
  const apply = page.getByRole("button", { name: "Apply" });

  await page.goto("/");
  await expect(repo).toHaveValue("");
  await expect(status).toHaveValue("pending");
  await expect(page.getByRole("cell", { name: "Run of A" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Run of B" })).toBeVisible();

  await repo.selectOption("e2e-filter-a");
  await apply.click();

  await expect(page).toHaveURL(/[?&]repo=e2e-filter-a(&|$)/);
  await expect(repo).toHaveValue("e2e-filter-a");
  await expect(status).toHaveValue("pending");
  await expect(runRows(page)).toHaveCount(1);
  await expect(runRows(page).getByRole("cell").nth(3)).toHaveText("Run of A");

  // Every run is pending: the decision endpoint comes in Slice 7.
  await status.selectOption("approved");
  await apply.click();

  await expect(page).toHaveURL(/[?&]status=approved(&|$)/);
  await expect(repo).toHaveValue("e2e-filter-a");
  await expect(status).toHaveValue("approved");
  await expect(page.getByText(NO_RUNS_MESSAGE)).toBeVisible();
  await expect(runRows(page)).toHaveCount(0);

  await status.selectOption("all");
  await apply.click();

  await expect(repo).toHaveValue("e2e-filter-a");
  await expect(status).toHaveValue("all");
  await expect(runRows(page)).toHaveCount(1);
  await expect(runRows(page).getByRole("cell").nth(3)).toHaveText("Run of A");
});

test("shows the message for an unknown repo and keeps it selected", async ({ page, request }) => {
  await submitRun(request, {
    repo: "e2e-known",
    branch: "main",
    title: "Known run",
    shaDigit: "7",
  });

  await page.goto("/?repo=e2e-no-such-repo&status=all");

  await expect(page.getByText(NO_RUNS_MESSAGE)).toBeVisible();
  await expect(runRows(page)).toHaveCount(0);
  await expect(page.getByLabel("Repo")).toHaveValue("e2e-no-such-repo");
  await expect(page.getByLabel("Repo").locator("option:checked")).toHaveText("e2e-no-such-repo");
  await expect(page.getByLabel("Status")).toHaveValue("all");
});

test("keeps names of 200 characters within the page", async ({ page, request }) => {
  await submitRun(request, {
    repo: "r".repeat(200),
    branch: "b".repeat(200),
    title: "t".repeat(200),
    shaDigit: "8",
  });

  await page.goto("/");

  await expect(page.getByRole("cell", { name: "t".repeat(200) })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test("shows the filters of the listed runs after going back", async ({ page, request }) => {
  await submitRun(request, { repo: "e2e-back", branch: "main", title: "Back run", shaDigit: "9" });
  const repo = page.getByLabel("Repo");
  const status = page.getByLabel("Status");

  await page.goto("/");
  await repo.selectOption("e2e-back");
  await status.selectOption("all");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/[?&]repo=e2e-back(&|$)/);
  await expect(status).toHaveValue("all");

  await page.goBack();

  await expect(page).not.toHaveURL(/repo=/);
  await expect(repo).toHaveValue("");
  await expect(status).toHaveValue("pending");
});
