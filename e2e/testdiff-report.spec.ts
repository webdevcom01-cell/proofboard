import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";

/** A real report from testdiff v0.2.0. */
const REAL_REPORT = JSON.parse(
  `{"schemaVersion":1,"base":{"ref":"main","mergeBase":"b5d5caa314f2a8e6a121cb7c84830debb1518d68"},"head":{"commit":"88848572ec9309d597ae70d560ac81ff19e8519c"},"findings":[{"kind":"test-deleted","path":"a.test.ts","testName":"suite > deleted","basePath":"a.test.ts","baseLine":5},{"kind":"literal-changed","path":"a.test.ts","line":2,"testName":"suite > literal","matcher":"toBe","baseExpected":"1","headExpected":"2"},{"kind":"expect-count-decreased","path":"a.test.ts","line":3,"testName":"suite > count","baseCount":2,"headCount":1},{"kind":"test-disabled","path":"a.test.ts","line":4,"testName":"suite > disabled","modifier":"skip","appliedTo":"test"},{"kind":"only-added","path":"a.test.ts","line":5,"target":{"type":"test","name":"suite > only"}},{"kind":"allow-missing-reason","path":"a.test.ts","line":8,"source":"marker"},{"kind":"file-deleted","path":"b.test.ts"}],"allowed":[{"finding":{"kind":"test-deleted","path":"a.test.ts","testName":"suite > allowed deleted","basePath":"a.test.ts","baseLine":6},"reason":"replaced by another test","source":{"type":"allow-file","line":1}},{"finding":{"kind":"literal-changed","path":"a.test.ts","line":7,"testName":"suite > ok","matcher":"toBe","baseExpected":"\\"x\\"","headExpected":"\\"y\\""},"reason":"the label changed on purpose","source":{"type":"marker","path":"a.test.ts","line":6}}]}`,
) as Record<string, unknown>;

// The run's commitSha must equal the report's head.commit (R6).
const COMMIT_SHA = "88848572ec9309d597ae70d560ac81ff19e8519c";
const REPO = "e2e-testdiff-report";

function reportWith(findings: unknown[], allowed: unknown[] = []): Record<string, unknown> {
  return { ...REAL_REPORT, findings, allowed };
}

/** Data reaches the board only through the real ingest endpoint. Returns the run id. */
async function submitRun(
  request: APIRequestContext,
  title: string,
  testdiff?: Record<string, unknown>,
): Promise<string> {
  const run = {
    repo: REPO,
    branch: `feat/${title.toLowerCase().replaceAll(" ", "-")}`,
    commitSha: COMMIT_SHA,
    title,
    checks: [{ name: "unit", status: "passed", command: "npm test" }],
    ...(testdiff !== undefined && { testdiff }),
  };
  const form = new FormData();
  form.append("run", JSON.stringify(run));
  const response = await request.post("/api/runs", { multipart: form });
  expect(response.status()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return id;
}

function section(page: Page, heading: string): Locator {
  return page.locator(`xpath=//h3[normalize-space()="${heading}"]/following-sibling::ol[1]/li`);
}

/**
 * The rendered text. `toHaveText` collapses runs of spaces, and `textContent`
 * keeps them even when the CSS would collapse them on screen.
 */
function innerTexts(locator: Locator): Promise<string[]> {
  return locator.evaluateAll((elements) =>
    elements.map(
      // biome-ignore lint/performance/useDomNodeTextContent: the test checks what is rendered, which only innerText shows
      (element) => (element as HTMLElement).innerText,
    ),
  );
}

test("shows every kind of finding and both allowed entries of a real report", async ({
  page,
  request,
}) => {
  const id = await submitRun(request, "Testdiff real report", REAL_REPORT);

  await page.goto(`/runs/${id}`);

  await expect(page.getByText("testdiff reported 7 findings and 2 allowed entries.")).toBeVisible();
  await expect(section(page, "Findings").locator("h4")).toHaveText([
    "test-deleted",
    "literal-changed",
    "expect-count-decreased",
    "test-disabled",
    "only-added",
    "allow-missing-reason",
    "file-deleted",
  ]);
  await expect(section(page, "Findings").locator("code")).toHaveText([
    "a.test.ts",
    "a.test.ts:2",
    "a.test.ts:3",
    "a.test.ts:4",
    "a.test.ts:5",
    "a.test.ts:8",
    "b.test.ts",
  ]);
  await expect(section(page, "Findings").first()).toContainText("suite > deleted");
  await expect(section(page, "Findings").first()).toContainText("a.test.ts:5");
  await expect(section(page, "Findings").nth(4)).toContainText("suite > only");
  const allowed = section(page, "Allowed");
  await expect(allowed.locator("h4")).toHaveText(["test-deleted", "literal-changed"]);
  await expect(allowed.first()).toContainText("replaced by another test");
  await expect(allowed.first()).toContainText(".testdiff-allow, line 1");
  await expect(allowed.nth(1)).toContainText("the label changed on purpose");
  await expect(allowed.nth(1)).toContainText("marker at a.test.ts:6");
  await expect(allowed.nth(1)).toContainText('"x"');
  await expect(allowed.nth(1)).toContainText('"y"');
});

test("tells a missing report from one with 0 findings, without entry headings", async ({
  page,
  request,
}) => {
  const missing = await submitRun(request, "Testdiff not submitted");
  const empty = await submitRun(request, "Testdiff with 0 findings", reportWith([]));

  await page.goto(`/runs/${missing}`);
  await expect(page.getByText("No testdiff report was submitted with this run.")).toBeVisible();
  await expect(page.locator("h3")).toHaveText(["unit"]);

  await page.goto(`/runs/${empty}`);
  await expect(page.getByText("testdiff reported 0 findings and 0 allowed entries.")).toBeVisible();
  await expect(page.locator("h3")).toHaveText(["unit"]);
});

test("shows a finding of an unknown kind with its raw JSON", async ({ page, request }) => {
  const finding = { kind: "kind-from-the-future", path: "c.test.ts", line: 9, extra: [1] };
  const id = await submitRun(request, "Testdiff unknown kind", reportWith([finding]));

  await page.goto(`/runs/${id}`);

  const item = section(page, "Findings");
  await expect(item.locator("h4")).toHaveText(["kind-from-the-future"]);
  await expect(item.locator("code")).toHaveText(["c.test.ts:9"]);
  expect(await item.locator("pre").textContent()).toBe(JSON.stringify(finding));
});

test("keeps every space of a value and long values within the page", async ({ page, request }) => {
  const literal = {
    kind: "literal-changed",
    path: "a b.ts",
    line: 1,
    testName: "t".repeat(3000),
    matcher: "toBe",
    baseExpected: '"a b"',
    headExpected: '"a  b"',
  };
  const id = await submitRun(
    request,
    "Testdiff spaces",
    reportWith([literal, { kind: "file-deleted", path: "a  b.ts" }]),
  );

  await page.goto(`/runs/${id}`);

  const findings = section(page, "Findings");
  expect(await innerTexts(findings.locator("code"))).toEqual(["a b.ts:1", "a  b.ts"]);
  expect(await innerTexts(findings.first().locator("dd"))).toEqual([
    "t".repeat(3000),
    "toBe",
    '"a b"',
    '"a  b"',
  ]);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});
