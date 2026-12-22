import { type APIRequestContext, expect, type Locator, test } from "@playwright/test";

// A valid 1x1 PNG, so the browser decodes it and reports its size.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

// A valid PNG, 4000 pixels wide and 1 high.
const PNG_4000X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAD6AAAAABAQAAAADiDGwNAAAADklEQVR42mNgGAUjDgAAAfUAAe8ljkEAAAAASUVORK5CYII=",
  "base64",
);

const ESCAPE = "\u001b";

interface Check {
  readonly name: string;
  readonly status: "passed" | "failed" | "skipped";
  readonly command: string;
  readonly durationMs?: number;
  readonly outputTail?: string;
}

interface Submission {
  readonly repo: string;
  readonly branch: string;
  readonly title: string;
  /** One hexadecimal digit, repeated into a full commit SHA. */
  readonly shaDigit: string;
  readonly prUrl?: string;
  readonly checks: readonly Check[];
  readonly screenshots?: readonly { readonly name: string; readonly bytes: typeof PNG_1X1 }[];
}

/** Data reaches the board only through the real ingest endpoint. Returns the run id. */
async function submitRun(request: APIRequestContext, submission: Submission): Promise<string> {
  const { shaDigit, screenshots, ...fields } = submission;
  const form = new FormData();
  form.append("run", JSON.stringify({ ...fields, commitSha: shaDigit.repeat(40) }));
  for (const screenshot of screenshots ?? []) {
    form.append("screenshot", new File([screenshot.bytes], screenshot.name, { type: "image/png" }));
  }
  const response = await request.post("/api/runs", { multipart: form });
  expect(response.status()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return id;
}

async function expectImageLoaded(image: Locator): Promise<void> {
  await image.scrollIntoViewIfNeeded();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
}

test("opens a run from the list and shows its checks and screenshots", async ({
  page,
  request,
}) => {
  const failedOutput = `\n${ESCAPE}[31mexpected 1 <script>alert(1)</script>${ESCAPE}[0m\n  at test.ts:1`;
  await submitRun(request, {
    repo: "e2e-detail",
    branch: "feat/detail",
    title: "Detail run",
    shaDigit: "a",
    checks: [
      { name: "unit", status: "passed", command: "npm test", durationMs: 0, outputTail: "ok" },
      { name: "e2e", status: "failed", command: "npm run test:e2e", outputTail: failedOutput },
      { name: "lint", status: "skipped", command: "npm run lint", outputTail: "" },
      { name: "build", status: "passed", command: "npm run build" },
    ],
    screenshots: [
      { name: "home.png", bytes: PNG_1X1 },
      { name: "../../<b>x</b>.png", bytes: PNG_1X1 },
    ],
  });
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));

  await page.goto("/?repo=e2e-detail");
  await page.getByRole("link", { name: "Detail run" }).click();

  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Detail run");
  await expect(page.getByRole("heading", { level: 3 })).toHaveText([
    "unit",
    "e2e",
    "lint",
    "build",
  ]);
  await expect(page.locator("details")).toHaveCount(2);
  await expect(page.locator("details[open]")).toHaveCount(1);
  const openOutput = page.locator("details[open] pre");
  expect(await openOutput.evaluate((element) => element.textContent)).toBe(failedOutput);
  await expect(page.getByText("The output is empty.")).toHaveCount(1);
  await expect(page.locator("figcaption")).toHaveText(["home.png", "../../<b>x</b>.png"]);
  await expectImageLoaded(page.getByRole("img", { name: "../../<b>x</b>.png" }));
  expect(consoleErrors).toEqual([]);
});

test("labels the older pending run as superseded, not the newer one", async ({ page, request }) => {
  const branch = {
    repo: "e2e-detail-retry",
    branch: "feat/retry",
    checks: [{ name: "unit", status: "passed", command: "npm test" }],
  } as const;
  const older = await submitRun(request, { ...branch, title: "First attempt", shaDigit: "b" });
  const newer = await submitRun(request, { ...branch, title: "Second attempt", shaDigit: "c" });

  await page.goto(`/runs/${older}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("First attempt");
  await expect(page.getByText("superseded", { exact: true })).toBeVisible();

  await page.goto(`/runs/${newer}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Second attempt");
  await expect(page.getByText("superseded", { exact: true })).toHaveCount(0);
});

test("answers 404 for an unknown run and links back to the list", async ({ page }) => {
  const response = await page.goto("/runs/no-such-run");

  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Run not found");
  await page.getByRole("link", { name: "All runs" }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("keeps long values and a wide image within the page", async ({ page, request }) => {
  const id = await submitRun(request, {
    repo: "r".repeat(200),
    branch: "b".repeat(200),
    // Not "t": run-list.spec.ts looks up its 200-character "t" title in the shared database.
    title: "u".repeat(200),
    shaDigit: "d",
    prUrl: `https://example.com/${"p".repeat(480)}`,
    checks: [
      {
        name: "n".repeat(200),
        // Failed, so the output is open: a closed one would hide an overflow.
        status: "failed",
        command: "c".repeat(2000),
        outputTail: "o".repeat(3000),
      },
    ],
    screenshots: [{ name: `${"i".repeat(251)}.png`, bytes: PNG_4000X1 }],
  });

  await page.goto(`/runs/${id}`);

  await expect(page.locator("details[open]")).toHaveCount(1);
  await expectImageLoaded(page.getByRole("img"));
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});
