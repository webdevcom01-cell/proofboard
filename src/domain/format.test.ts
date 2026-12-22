import { describe, expect, it } from "vitest";
import { formatDuration, formatUtcTime } from "./format";

describe("formatDuration", () => {
  it.each([
    [0, "0 ms"],
    [999, "999 ms"],
    [1000, "1.0 s"],
    [1050, "1.0 s"],
    [59999, "59.9 s"],
    [60000, "1 min 0 s"],
    [65000, "1 min 5 s"],
    [119999, "1 min 59 s"],
    [3600000, "60 min 0 s"],
  ])("formats %i ms as %j", (milliseconds, expected) => {
    expect(formatDuration(milliseconds)).toBe(expected);
  });
});

describe("formatUtcTime", () => {
  it("formats an ISO 8601 UTC time without the milliseconds", () => {
    expect(formatUtcTime("2026-12-22T01:02:03.456Z")).toBe("2026-12-22 01:02:03 UTC");
  });

  it("keeps the UTC date at midnight", () => {
    expect(formatUtcTime("2026-01-01T00:00:00.999Z")).toBe("2026-01-01 00:00:00 UTC");
  });
});
