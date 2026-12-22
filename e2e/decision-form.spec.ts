import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";

const NO_RUNS_MESSAGE = "No runs match these filters.";
const TITLE = "Run to decide in the form";
const OPTIONAL_SENTENCE =
  "A note is optional to approve this run. A note is always required for needs fix.";

// A valid 1x1 PNG.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

type Submission = {
  readonly checks?: readonly ("passed" | "failed" | "skipped")[];
  readonly findings?: readonly unknown[];
  readonly withScreenshot?: boolean;
};

/** Data reaches the board only through the real ingest endpoint. Returns the run id. */
async function submitRun(
  request: APIRequestContext,
  repo: string,
  submission: Submission = {},
): Promise<string> {
  const commitSha = "d".repeat(40);
  const run = {
    repo,
    branch: "feat/decision-form",
    commitSha,
    title: TITLE,
    checks: (submission.checks ?? ["passed"]).map((status, index) => ({
      name: `check ${index}`,
      status,
      command: "npm test",
    })),
    testdiff: submission.findings && {
      schemaVersion: 1,
      head: { commit: commitSha },
      findings: submission.findings,
      allowed: [],
    },
  };
  const form = new FormData();
  form.append("run", JSON.stringify(run));
  if (submission.withScreenshot === true) {
    form.append("screenshot", new File([PNG_1X1], "shot.png", { type: "image/png" }));
  }
  const response = await request.post("/api/runs", { multipart: form });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

function decisionForm(page: Page): Locator {
  return page.locator("form.decision-form");
}

/** Inside the form: Next.js adds its own route announcer with the same role. */
function formAlert(page: Page): Locator {
  return decisionForm(page).getByRole("alert");
}

/** The confirmation of a saved decision, inside the form. */
function formStatus(page: Page): Locator {
  return decisionForm(page).getByRole("status");
}

function runStatus(page: Page): Locator {
  return page
    .locator(".run-facts dt", { hasText: /^Status$/ })
    .locator("xpath=following-sibling::dd[1]");
}

function decisionFacts(page: Page): Locator {
  return page.locator("dl", { has: page.locator("dt", { hasText: /^Decided$/ }) });
}

async function expectListedAsApproved(page: Page, repo: string, label: string): Promise<void> {
  await page.goto(`/?repo=${encodeURIComponent(repo)}&status=approved`);
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr td").last()).toHaveText(label);
}

test("approves a run that needs no note without one", async ({ page, request }) => {
  const repo = "e2e-form-optional";
  const id = await submitRun(request, repo);
  await page.goto(`/runs/${id}`);
  await expect(page.getByText("No decision yet.")).toBeVisible();
  await expect(decisionForm(page)).toContainText(OPTIONAL_SENTENCE);

  await decisionForm(page).getByRole("button", { name: "Approve" }).click();

  await expect(runStatus(page)).toHaveText("approved");
  await expect(decisionFacts(page)).toContainText("No note.");
  await expectListedAsApproved(page, repo, "approved");
});

test("requires a note to approve a failed check and findings, then labels the override", async ({
  page,
  request,
}) => {
  const repo = "e2e-form-override";
  const id = await submitRun(request, repo, {
    checks: ["passed", "failed"],
    findings: [{ kind: "test-deleted" }, { kind: "file-deleted" }],
  });
  const decisionPosts: string[] = [];
  page.on("request", (sent) => {
    if (sent.method() === "POST" && sent.url().endsWith("/decision")) {
      decisionPosts.push(sent.url());
    }
  });
  await page.goto(`/runs/${id}`);
  await expect(decisionForm(page)).toContainText(
    "A note is required to approve this run: it has 1 failed check, 2 testdiff findings. A note is always required for needs fix.",
  );

  await decisionForm(page).getByRole("button", { name: "Approve" }).click();

  await expect(formAlert(page)).toHaveText("Approve: a note is required.");
  expect(decisionPosts).toEqual([]);
  await expect(runStatus(page)).toHaveText("pending");

  await page.getByLabel("Note").fill("The failure is a known flake.");
  await decisionForm(page).getByRole("button", { name: "Approve" }).click();

  await expect(runStatus(page)).toHaveText("approved override");
  expect(decisionPosts).toHaveLength(1);
  await expectListedAsApproved(page, repo, "approved override");
});

test("shows a needs-fix note exactly as typed, also after a reload", async ({ page, request }) => {
  const note = "  Fix the test:\n\tit  waits too long ";
  const id = await submitRun(request, "e2e-form-note");
  await page.goto(`/runs/${id}`);

  await page.getByLabel("Note").fill(note);
  await decisionForm(page).getByRole("button", { name: "Needs fix" }).click();

  await expect(runStatus(page)).toHaveText("needs-fix");
  // toHaveText would collapse the spaces, so the exact text is compared.
  await expect.poll(() => decisionFacts(page).locator("pre").textContent()).toBe(note);
  await page.reload();
  await expect.poll(() => decisionFacts(page).locator("pre").textContent()).toBe(note);
  await expect(page.getByLabel("Note")).toHaveValue(note);
});

test("keeps the note and the status when the decision fails", async ({ page, request }) => {
  const id = await submitRun(request, "e2e-form-failure");
  await page.route("**/api/runs/*/decision", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: '{"error":{"code":"internal"}}',
    }),
  );
  await page.goto(`/runs/${id}`);

  await page.getByLabel("Note").fill("Keep this note.");
  await decisionForm(page).getByRole("button", { name: "Needs fix" }).click();

  await expect(formAlert(page)).toHaveText("The decision was not saved (internal).");
  await expect(formStatus(page)).toHaveText("");
  await expect(page.getByLabel("Note")).toHaveValue("Keep this note.");
  await expect(runStatus(page)).toHaveText("pending");
  await expect(decisionForm(page).getByRole("button", { name: "Approve" })).toBeEnabled();
  await expect(decisionForm(page).getByRole("button", { name: "Needs fix" })).toBeEnabled();
});

test("confirms each saved decision next to the buttons", async ({ page, request }) => {
  const id = await submitRun(request, "e2e-form-confirm");
  await page.goto(`/runs/${id}`);
  await expect(formStatus(page)).toHaveText("");

  await decisionForm(page).getByRole("button", { name: "Approve" }).click();

  await expect(formStatus(page)).toHaveText("The decision was saved: approved.");
  await expect(runStatus(page)).toHaveText("approved");

  await page.getByLabel("Note").fill("The output is wrong after all.");
  await decisionForm(page).getByRole("button", { name: "Needs fix" }).click();

  await expect(formStatus(page)).toHaveText("The decision was saved: needs fix.");
  await expect(runStatus(page)).toHaveText("needs-fix");

  // A later decision that fails takes the confirmation away.
  await page.route("**/api/runs/*/decision", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: '{"error":{"code":"internal"}}',
    }),
  );
  await decisionForm(page).getByRole("button", { name: "Approve" }).click();

  await expect(formAlert(page)).toHaveText("The decision was not saved (internal).");
  await expect(formStatus(page)).toHaveText("");
  await expect(runStatus(page)).toHaveText("needs-fix");
});

test("empties a note of only spaces once it is saved as no note", async ({ page, request }) => {
  const id = await submitRun(request, "e2e-form-blank-note");
  await page.goto(`/runs/${id}`);

  await page.getByLabel("Note").fill("   ");
  await decisionForm(page).getByRole("button", { name: "Approve" }).click();

  await expect(formStatus(page)).toHaveText("The decision was saved: approved.");
  await expect(decisionFacts(page)).toContainText("No note.");
  await expect(page.getByLabel("Note")).toHaveValue("");
});

test("the list no longer shows an approved run after Back", async ({ page, request }) => {
  const repo = "e2e-form-back";
  await submitRun(request, repo);
  await page.goto(`/?repo=${encodeURIComponent(repo)}`);

  await page.getByRole("link", { name: TITLE }).click();
  await decisionForm(page).getByRole("button", { name: "Approve" }).click();
  await expect(runStatus(page)).toHaveText("approved");
  await page.goBack();

  await expect(page.getByText(NO_RUNS_MESSAGE)).toBeVisible();
});

test("a page from another port cannot show the run page in a frame", async ({
  page,
  request,
  baseURL,
}) => {
  const id = await submitRun(request, "e2e-form-frame");
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      `<!doctype html><title>Other origin</title><iframe src="${baseURL}/runs/${id}"></iframe>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;

    await page.goto(`http://127.0.0.1:${port}/`);

    await expect
      .poll(() =>
        page
          .frames()
          .find((frame) => frame !== page.mainFrame())
          ?.url(),
      )
      .toBe("chrome-error://chromewebdata/");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function headerValues(headers: readonly { name: string; value: string }[], name: string): string[] {
  return headers
    .filter((header) => header.name.toLowerCase() === name)
    .map((header) => header.value);
}

test("pages and artifacts forbid frames, and artifacts keep their own policy", async ({
  request,
}) => {
  const id = await submitRun(request, "e2e-form-headers", { withScreenshot: true });

  const runPage = await request.get(`/runs/${id}`);
  expect(runPage.status()).toBe(200);
  expect(headerValues(runPage.headersArray(), "x-frame-options")).toEqual(["DENY"]);

  const artifactId = /\/api\/artifacts\/([0-9a-f-]{36})/.exec(await runPage.text())?.[1];
  expect(artifactId).toBeDefined();
  const artifact = await request.get(`/api/artifacts/${artifactId}`);
  expect(artifact.status()).toBe(200);
  const headers = artifact.headersArray();
  expect(headerValues(headers, "content-security-policy")).toEqual(["default-src 'none'; sandbox"]);
  expect(headerValues(headers, "x-frame-options")).toEqual(["DENY"]);
});

test("disables both buttons while the decision is being sent", async ({ page, request }) => {
  const id = await submitRun(request, "e2e-form-in-flight");
  let releaseDecision: () => void = () => {};
  const decisionReleased = new Promise<void>((resolve) => {
    releaseDecision = resolve;
  });
  await page.route("**/api/runs/*/decision", async (route) => {
    await decisionReleased;
    await route.continue();
  });
  await page.goto(`/runs/${id}`);
  const approve = decisionForm(page).getByRole("button", { name: "Approve" });
  const needsFix = decisionForm(page).getByRole("button", { name: "Needs fix" });

  await approve.click();

  await expect(approve).toBeDisabled();
  await expect(needsFix).toBeDisabled();
  releaseDecision();
  await expect(approve).toBeEnabled();
  await expect(runStatus(page)).toHaveText("approved");
});

test("the proxy's 403 and 404 and the not-found page forbid frames too", async ({ request }) => {
  const responses = [
    { status: 404, response: await request.get("/runs/%zz") },
    { status: 403, response: await request.get("/", { headers: { Host: "evil.com" } }) },
    {
      status: 404,
      response: await request.get("/runs/00000000-0000-4000-8000-000000000000"),
    },
  ];

  for (const { status, response } of responses) {
    expect(response.status()).toBe(status);
    expect(headerValues(response.headersArray(), "x-frame-options")).toEqual(["DENY"]);
  }
});
