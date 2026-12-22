import { describe, expect, it } from "vitest";
import { isLocalRequest } from "./local-request";

describe("isLocalRequest", () => {
  it.each(["localhost", "127.0.0.1", "localhost:3000", "127.0.0.1:3210", "LOCALHOST:3000"])(
    "accepts the host %j",
    (host) => {
      expect(isLocalRequest(host, null)).toBe(true);
    },
  );

  it.each([
    null,
    "",
    "evil.com",
    "localhost.evil.com",
    "127.0.0.1.evil.com",
    "evil.com@localhost",
    "localhost:abc",
    "localhost:",
    "0.0.0.0",
    "[::1]",
    " localhost",
    "localhost\n",
  ])("rejects the host %j", (host) => {
    expect(isLocalRequest(host, null)).toBe(false);
  });

  it.each([
    ["localhost:3000", "http://localhost:3000"],
    ["localhost:3000", "https://localhost:3000"],
    ["localhost:3000", "http://LOCALHOST:3000"],
    ["LOCALHOST:3000", "http://localhost:3000"],
    ["127.0.0.1:3210", "http://127.0.0.1:3210"],
    ["localhost", "http://localhost"],
  ])("accepts the host %j with the origin %j", (host, origin) => {
    expect(isLocalRequest(host, origin)).toBe(true);
  });

  it.each([
    "",
    "null",
    "https://evil.com",
    "http://localhost.evil.com",
    "http://evil.com@localhost",
    "localhost:3000",
    "ftp://localhost",
    "http://localhost:3000/",
    "http://localhost",
    "http://localhost:9999",
    "https://localhost:9999",
    "http://localhost:30000",
    "http://localhost:300",
    "http://127.0.0.1:3000",
  ])("rejects the origin %j", (origin) => {
    expect(isLocalRequest("localhost:3000", origin)).toBe(false);
  });

  it("rejects a foreign host even when the origin is local", () => {
    expect(isLocalRequest("evil.com", "http://localhost:3000")).toBe(false);
  });
});
