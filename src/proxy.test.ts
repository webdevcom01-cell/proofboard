import { describe, expect, it } from "vitest";
import * as proxyModule from "./proxy";

const { proxy } = proxyModule;

function buildRequest(
  method: string,
  headers: Record<string, string>,
  pathname = "/api/runs",
): Request {
  const request = new Request(`http://127.0.0.1:3000${pathname}`, { method, headers });
  // A runtime that dropped a header would make the 403 tests pass for the
  // wrong reason, so every header must survive construction.
  for (const [name, value] of Object.entries(headers)) {
    expect(request.headers.get(name)).toBe(value);
  }
  return request;
}

describe("proxy", () => {
  it.each(["GET", "POST"])("rejects a foreign Host on %s", (method) => {
    const response = proxy(buildRequest(method, { host: "evil.com" }));

    expect(response?.status).toBe(403);
  });

  it("rejects a foreign Origin with a local Host", () => {
    const response = proxy(
      buildRequest("POST", { host: "localhost:3000", origin: "https://evil.com" }),
    );

    expect(response?.status).toBe(403);
  });

  it("lets a request without Origin continue", () => {
    const request = buildRequest("GET", { host: "localhost:3000" });

    expect(request.headers.has("origin")).toBe(false);
    expect(proxy(request)).toBeUndefined();
  });

  it("lets an Origin with the same host and port as Host continue", () => {
    const response = proxy(
      buildRequest("POST", { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" }),
    );

    expect(response).toBeUndefined();
  });

  it("answers 403 to a local Origin on another port", () => {
    const response = proxy(
      buildRequest("POST", { host: "127.0.0.1:3000", origin: "http://127.0.0.1:9999" }),
    );

    expect(response?.status).toBe(403);
  });

  it("answers 403 with the error contract as JSON", async () => {
    const response = proxy(buildRequest("GET", { host: "evil.com" }));

    expect(response?.headers.get("content-type")).toBe("application/json");
    expect(await response?.text()).toBe('{"error":{"code":"forbidden"}}');
  });

  it("answers 404 not_found to a local request for a path that does not decode", async () => {
    const request = buildRequest("GET", { host: "localhost:3000" }, "/runs/%zz");
    expect(new URL(request.url).pathname).toBe("/runs/%zz");

    const response = proxy(request);

    expect(response?.status).toBe(404);
    expect(response?.headers.get("content-type")).toBe("application/json");
    expect(await response?.text()).toBe('{"error":{"code":"not_found"}}');
  });

  it("answers 403 to a foreign Host before it checks the path", () => {
    const response = proxy(buildRequest("GET", { host: "evil.com" }, "/runs/%zz"));

    expect(response?.status).toBe(403);
  });

  it("lets a local request for a path with a valid escape continue", () => {
    const request = buildRequest("GET", { host: "localhost:3000" }, "/runs/a%20b");
    expect(new URL(request.url).pathname).toBe("/runs/a%20b");

    expect(proxy(request)).toBeUndefined();
  });

  it("exports only the proxy function, so no matcher narrows its coverage", () => {
    expect(Object.keys(proxyModule)).toEqual(["proxy"]);
  });
});
