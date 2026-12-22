import { readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

// A valid 1x1 PNG, so the browser decodes it and reports its size.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * Submits a run with one PNG through the real ingest. No screen shows the
 * artifact id yet, so it is read from the one file name in `artifacts/<runId>/`.
 */
async function submitImage(request: APIRequestContext, shaDigit: string): Promise<string> {
  const run = {
    repo: "e2e-artifacts",
    branch: `feat/${shaDigit}`,
    commitSha: shaDigit.repeat(40),
    title: "Run with an image",
    checks: [{ name: "test", status: "passed", command: "npm test" }],
  };
  const form = new FormData();
  form.append("run", JSON.stringify(run));
  form.append("screenshot", new File([PNG_1X1], "shot.png", { type: "image/png" }));
  const response = await request.post("/api/runs", { multipart: form });
  expect(response.status()).toBe(201);
  const { id: runId } = (await response.json()) as { id: string };
  const dataDirectory = process.env.PROOFBOARD_E2E_DATA_DIR;
  if (dataDirectory === undefined) {
    throw new Error("PROOFBOARD_E2E_DATA_DIR is not set.");
  }
  const files = readdirSync(path.join(dataDirectory, "artifacts", runId));
  expect(files).toEqual([expect.stringMatching(/\.png$/)]);
  return path.basename(files[0] ?? "", ".png");
}

/** Adds an image with this source to the page and returns its natural width once it settles. */
function loadImage(page: Page, source: string): Promise<number> {
  return page.evaluate(
    (src) =>
      new Promise<number>((resolve) => {
        const image = new Image();
        image.onload = () => resolve(image.naturalWidth);
        image.onerror = () => resolve(image.naturalWidth);
        image.src = src;
        document.body.append(image);
      }),
    source,
  );
}

test("loads a submitted image in a page of the board", async ({ page, request }) => {
  const artifactId = await submitImage(request, "a");

  await page.goto("/");

  expect(await loadImage(page, `/api/artifacts/${artifactId}`)).toBeGreaterThan(0);
});

test("does not show the image in a page from another origin", async ({
  page,
  request,
  baseURL,
}) => {
  const artifactId = await submitImage(request, "b");
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<!doctype html><title>Other origin</title><body></body>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;

    await page.goto(`http://127.0.0.1:${port}/`);

    expect(await loadImage(page, `${baseURL}/api/artifacts/${artifactId}`)).toBe(0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("answers 403 to an artifact request with a foreign Host", async ({ request }) => {
  const artifactId = await submitImage(request, "c");

  const response = await request.get(`/api/artifacts/${artifactId}`, {
    headers: { Host: "evil.com" },
  });

  expect(response.status()).toBe(403);
});
