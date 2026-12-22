import { describe, expect, it } from "vitest";
import { isDecodablePath } from "./request-path";

describe("isDecodablePath", () => {
  it.each([
    "/",
    "/runs/abc",
    "/runs/a%20b",
    "/runs/%C4%8D",
    "/api/runs/..%2F..%2Fx/decision",
    "/%25",
  ])("accepts %j", (pathname) => {
    expect(isDecodablePath(pathname)).toBe(true);
  });

  it.each(["/%", "/runs/%zz", "/runs/%E0%A4%A", "/runs/%C4", "/api/artifacts/%FF"])(
    "rejects %j",
    (pathname) => {
      expect(isDecodablePath(pathname)).toBe(false);
    },
  );
});
