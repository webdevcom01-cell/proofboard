import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";

const NO_RUNS_MESSAGE = "No runs match these filters.";

/**
 * Sends a run as multipart from the page that is open, the way a form or a
 * `no-cors` fetch can without a CORS preflight. The response cannot be read
 * across origins, so the result is judged by the list.
 */
async function postRunFromPage(page: Page, url: string, repo: string): Promise<void> {
  await page.evaluate(
    async ({ url, repo }) => {
      const form = new FormData();
      form.append(
        "run",
        JSON.stringify({
          repo,
          branch: "feat/origin",
          commitSha: "f".repeat(40),
          title: "Run sent from a page",
          checks: [{ name: "test", status: "passed", command: "npm test" }],
        }),
      );
      await fetch(url, { method: "POST", body: form, mode: "no-cors" });
    },
    { url, repo },
  );
}

test("a page of the board can send a run, a page on another port cannot", async ({
  page,
  baseURL,
}) => {
  const ownRepo = "e2e-origin-own-page";
  const otherRepo = "e2e-origin-other-port";
  const runsUrl = `${baseURL}/api/runs`;

  await page.goto("/");
  await postRunFromPage(page, runsUrl, ownRepo);

  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<!doctype html><title>Other origin</title><body></body>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/`);
    await postRunFromPage(page, runsUrl, otherRepo);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  await page.goto(`/?repo=${ownRepo}`);
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.goto(`/?repo=${otherRepo}`);
  await expect(page.getByText(NO_RUNS_MESSAGE)).toBeVisible();
});
