import { describe, expect, it } from "vitest";
import { parseTestdiff, summarizeTestdiff } from "./testdiff-report";

const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const MAX_BYTES = 1048576;

function validReport(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    base: { ref: "origin/main", mergeBase: OTHER_SHA },
    head: { commit: COMMIT_SHA },
    findings: [{ kind: "test-deleted", path: "a.test.ts", testName: "x" }],
    allowed: [],
  };
}

function without(source: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([name]) => name !== key));
}

function expectError(report: unknown, error: string): void {
  expect(parseTestdiff(report, COMMIT_SHA)).toEqual({ ok: false, error });
}

/** A valid report whose compact JSON is exactly `byteLength` bytes, padded with "é" and "a". */
function reportOfBytes(byteLength: number): Record<string, unknown> {
  const empty = Buffer.byteLength(JSON.stringify({ ...validReport(), padding: "" }), "utf8");
  const missing = byteLength - empty;
  // "é" is 2 bytes as UTF-8; one "a" makes up an odd remainder.
  const padding = "é".repeat(Math.floor(missing / 2)) + "a".repeat(missing % 2);
  return { ...validReport(), padding };
}

describe("parseTestdiff: valid reports", () => {
  it("accepts an absent report", () => {
    expect(parseTestdiff(undefined, COMMIT_SHA)).toEqual({ ok: true, value: undefined });
  });

  it("returns the report as compact JSON text", () => {
    expect(parseTestdiff(validReport(), COMMIT_SHA)).toEqual({
      ok: true,
      value: JSON.stringify(validReport()),
    });
  });

  it("keeps unknown fields and unknown finding kinds", () => {
    const report = {
      ...validReport(),
      future: { nested: [1, 2] },
      head: { commit: COMMIT_SHA, branch: "feat/x" },
      findings: [{ kind: "kind-from-the-future", extra: true }],
      allowed: [{ finding: { kind: "unknown" }, reason: "why", source: { type: "marker" } }],
    };

    expect(parseTestdiff(report, COMMIT_SHA)).toEqual({ ok: true, value: JSON.stringify(report) });
  });

  it("accepts an upper-case head.commit and stores it as sent", () => {
    const report = { ...validReport(), head: { commit: COMMIT_SHA.toUpperCase() } };

    expect(parseTestdiff(report, COMMIT_SHA)).toEqual({ ok: true, value: JSON.stringify(report) });
  });
});

describe("parseTestdiff: shape", () => {
  it.each([[null], ["report"], [[validReport()]], [42]])("rejects the report %j", (report) => {
    expectError(report, "testdiff: must be an object");
  });

  it.each([
    ["schemaVersion", "testdiff.schemaVersion: must be the number 1"],
    ["head", "testdiff.head: must be an object"],
    ["findings", "testdiff.findings: must be an array"],
    ["allowed", "testdiff.allowed: must be an array"],
  ])("rejects a missing %s", (field, message) => {
    expectError(without(validReport(), field), message);
  });

  it.each([[2], ["1"], [null], [1.5]])("rejects the schemaVersion %j", (schemaVersion) => {
    expectError(
      { ...validReport(), schemaVersion },
      "testdiff.schemaVersion: must be the number 1",
    );
  });

  it.each([[null], ["abc"], [[]], [42]])("rejects the head %j", (head) => {
    expectError({ ...validReport(), head }, "testdiff.head: must be an object");
  });

  it.each([[undefined], [null], [42], [COMMIT_SHA.slice(1)], [`${COMMIT_SHA} `]])(
    "rejects the head.commit %j",
    (commit) => {
      expectError(
        { ...validReport(), head: { commit } },
        "testdiff.head.commit: must be the full commit SHA, 40 hexadecimal characters",
      );
    },
  );

  it.each(["findings", "allowed"])("rejects %s that is not an array", (field) => {
    for (const value of [null, {}, "[]", 0]) {
      expectError({ ...validReport(), [field]: value }, `testdiff.${field}: must be an array`);
    }
  });
});

describe("parseTestdiff: commit (R6)", () => {
  it("rejects a report for another commit", () => {
    expectError(
      { ...validReport(), head: { commit: OTHER_SHA } },
      `testdiff.head.commit: must equal commitSha ${COMMIT_SHA}, got ${OTHER_SHA}`,
    );
  });
});

describe("parseTestdiff: size", () => {
  it("accepts 1048576 bytes of compact JSON with multi-byte text and rejects one more", () => {
    const atLimit = reportOfBytes(MAX_BYTES);
    const overLimit = reportOfBytes(MAX_BYTES + 1);

    expect(JSON.stringify(atLimit)).toContain("é");
    expect(parseTestdiff(atLimit, COMMIT_SHA)).toMatchObject({ ok: true });
    expectError(
      overLimit,
      `testdiff: must be at most ${MAX_BYTES} bytes as compact UTF-8 JSON, got ${MAX_BYTES + 1}`,
    );
  });

  it("rejects 100000 nesting levels without throwing", () => {
    let nested: unknown = [];
    for (let level = 0; level < 100000; level += 1) {
      nested = [nested];
    }

    expectError(
      { ...validReport(), findings: [nested] },
      "testdiff: is nested too deeply to serialize",
    );
  });
});

describe("summarizeTestdiff", () => {
  it("returns not submitted for NULL", () => {
    expect(summarizeTestdiff(null)).toEqual({ kind: "not-submitted" });
  });

  it("counts findings and allowed, including 0", () => {
    const report = { ...validReport(), findings: [{}, {}, {}], allowed: [{}] };

    expect(summarizeTestdiff(JSON.stringify(report))).toEqual({
      kind: "reported",
      findings: 3,
      allowed: 1,
    });
    expect(
      summarizeTestdiff(JSON.stringify({ ...validReport(), findings: [], allowed: [] })),
    ).toEqual({ kind: "reported", findings: 0, allowed: 0 });
  });

  it.each(["", "not json", "{", "null", "[]", '"text"'])("returns unreadable for %j", (text) => {
    expect(summarizeTestdiff(text)).toEqual({ kind: "unreadable" });
  });

  it("returns unreadable for a stored report of the wrong shape", () => {
    expect(summarizeTestdiff(JSON.stringify(without(validReport(), "allowed")))).toEqual({
      kind: "unreadable",
    });
    expect(summarizeTestdiff(JSON.stringify({ ...validReport(), schemaVersion: 2 }))).toEqual({
      kind: "unreadable",
    });
  });
});
