import { expect, test } from "@playwright/test";

// Vitest calls the proxy directly and never reaches Next.js, which answered
// 500 to these paths before any route ran. Only the real server proves the
// 500 is gone.

const NOT_FOUND_BODY = { error: { code: "not_found" } };

for (const path of ["/runs/%zz", "/runs/%E0%A4%A", "/api/artifacts/%FF", "/%"]) {
  test(`GET ${path} answers 404 not_found`, async ({ request }) => {
    const response = await request.get(path);

    expect(response.status()).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND_BODY);
  });
}

test("a valid decision to a run path that does not decode answers 404 not_found", async ({
  request,
}) => {
  const response = await request.post("/api/runs/%zz/decision", {
    data: { status: "approved" },
  });

  expect(response.status()).toBe(404);
  expect(await response.json()).toEqual(NOT_FOUND_BODY);
});

test("a path that does not decode with a foreign Host answers 403", async ({ request }) => {
  const response = await request.get("/runs/%zz", { headers: { Host: "evil.com" } });

  expect(response.status()).toBe(403);
  expect(await response.json()).toEqual({ error: { code: "forbidden" } });
});
