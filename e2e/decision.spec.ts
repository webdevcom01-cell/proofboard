import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const NO_RUNS_MESSAGE = "No runs match these filters.";
const TITLE = "Run to decide";

/** Submits a run that needs no note to approve, and returns its id. */
async function submitRun(request: APIRequestContext, repo: string): Promise<string> {
  const run = {
    repo,
    branch: "feat/decision",
    commitSha: "e".repeat(40),
    title: TITLE,
    checks: [{ name: "test", status: "passed", command: "npm test" }],
  };
  const form = new FormData();
  form.append("run", JSON.stringify(run));
  const response = await request.post("/api/runs", { multipart: form });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** The list filtered to this repo shows the run as pending. */
async function expectPending(page: Page, repo: string): Promise<void> {
  await page.goto(`/?repo=${encodeURIComponent(repo)}`);
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr")).toContainText(TITLE);
  await expect(page.locator("tbody tr")).toContainText("pending");
}

test("an approved run leaves the default list and is listed as approved", async ({
  page,
  request,
}) => {
  const repo = "e2e-decision-approve";
  const id = await submitRun(request, repo);

  const response = await request.post(`/api/runs/${id}/decision`, {
    data: { status: "approved" },
  });

  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ id, status: "approved" });
  await page.goto(`/?repo=${repo}`);
  await expect(page.getByText(NO_RUNS_MESSAGE)).toBeVisible();
  await page.goto(`/?repo=${repo}&status=approved`);
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr")).toContainText(TITLE);
});

test("a page from another port cannot decide a run, as JSON or as text", async ({
  page,
  request,
  baseURL,
}) => {
  const repo = "e2e-decision-cross-origin";
  const id = await submitRun(request, repo);
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<!doctype html><title>Other origin</title><body></body>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/`);

    // Judged by the list afterwards: Playwright does not report these blocked
    // responses, so waiting for one would time out.
    const outcomes = await page.evaluate(async (url) => {
      const body = JSON.stringify({ status: "approved" });
      const attempts = ["application/json", "text/plain"].map(async (type) => {
        try {
          const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": type },
            body,
          });
          return `${type}: answered ${response.status}`;
        } catch {
          return `${type}: failed`;
        }
      });
      return Promise.all(attempts);
    }, `${baseURL}/api/runs/${id}/decision`);

    expect(outcomes).toEqual(["application/json: failed", "text/plain: failed"]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await expectPending(page, repo);
});

test("a decision with a foreign Host or Origin answers 403", async ({ page, request }) => {
  const repo = "e2e-decision-forbidden";
  const id = await submitRun(request, repo);

  const foreignHeaders: readonly Record<string, string>[] = [
    { Host: "evil.com" },
    { Origin: "http://evil.com" },
  ];
  for (const headers of foreignHeaders) {
    const response = await request.post(`/api/runs/${id}/decision`, {
      headers,
      data: { status: "approved" },
    });
    expect(response.status()).toBe(403);
  }

  await expectPending(page, repo);
});
