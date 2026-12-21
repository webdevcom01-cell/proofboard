import { describe, expect, it } from "vitest";
import { parseRunInput } from "./run-input";

const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";

function minimalCheck(): Record<string, unknown> {
  return { name: "test", status: "passed", command: "npm test" };
}

function minimalRun(): Record<string, unknown> {
  return {
    repo: "proofboard",
    branch: "main",
    commitSha: COMMIT_SHA,
    title: "Add ingest",
    checks: [minimalCheck()],
  };
}

function runWithCheck(check: unknown): Record<string, unknown> {
  return { ...minimalRun(), checks: [check] };
}

function without(source: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([name]) => name !== key));
}

function expectValid(input: unknown): void {
  expect(parseRunInput(input)).toMatchObject({ ok: true });
}

function expectError(input: unknown, error: string): void {
  expect(parseRunInput(input)).toEqual({ ok: false, error });
}

describe("parseRunInput: valid input", () => {
  it("accepts a minimal run", () => {
    expect(parseRunInput(minimalRun())).toEqual({ ok: true, value: minimalRun() });
  });

  it("accepts a full run and ignores unknown keys", () => {
    const full = {
      repo: "proofboard",
      branch: "feat/ingest",
      commitSha: COMMIT_SHA,
      title: "Add ingest",
      prUrl: "https://github.com/example/proofboard/pull/3",
      checks: [
        { name: "test", status: "passed", command: "npm test", durationMs: 1200, outputTail: "ok" },
        { name: "lint", status: "failed", command: "npm run lint", durationMs: 0, outputTail: "" },
        { name: "build", status: "skipped", command: "npm run build" },
      ],
    };
    const withUnknownKeys = {
      ...full,
      extra: true,
      checks: full.checks.map((check) => ({ ...check, extra: 1 })),
    };

    expect(parseRunInput(withUnknownKeys)).toEqual({ ok: true, value: full });
  });

  it("keeps strings as sent, without trimming", () => {
    const result = parseRunInput({ ...minimalRun(), repo: " proofboard ", title: "Add ingest\n" });

    expect(result).toMatchObject({
      ok: true,
      value: { repo: " proofboard ", title: "Add ingest\n" },
    });
  });
});

describe("parseRunInput: the JSON value", () => {
  it.each([[[minimalRun()]], [null], ["text"], [42], [true]])("rejects %j", (input) => {
    expectError(input, "run: must be a JSON object");
  });
});

describe("parseRunInput: run text fields", () => {
  const fields = ["repo", "branch", "title"];

  it.each(fields)("rejects a missing %s", (field) => {
    expectError(without(minimalRun(), field), `${field}: is required`);
  });

  it.each(fields.flatMap((field) => [42, null, ["a"]].map((value) => [field, value] as const)))(
    "rejects %s of the wrong type %j",
    (field, value) => {
      expectError({ ...minimalRun(), [field]: value }, `${field}: must be a string`);
    },
  );

  it.each(fields.flatMap((field) => ["", "   ", "\n\t"].map((value) => [field, value] as const)))(
    "rejects a blank %s %j",
    (field, value) => {
      expectError({ ...minimalRun(), [field]: value }, `${field}: must not be blank`);
    },
  );

  it.each(fields)("accepts %s of 200 characters and rejects 201", (field) => {
    expectValid({ ...minimalRun(), [field]: "a".repeat(200) });
    expectError(
      { ...minimalRun(), [field]: "a".repeat(201) },
      `${field}: must be at most 200 characters, got 201`,
    );
  });
});

describe("parseRunInput: commitSha", () => {
  const invalid = "commitSha: must be the full commit SHA, 40 hexadecimal characters";

  it("rejects a missing commitSha", () => {
    expectError(without(minimalRun(), "commitSha"), "commitSha: is required");
  });

  it.each([[42], [null]])("rejects the wrong type %j", (value) => {
    expectError({ ...minimalRun(), commitSha: value }, "commitSha: must be a string");
  });

  it.each([
    "",
    COMMIT_SHA.slice(0, 39),
    `${COMMIT_SHA}0`,
    `g${COMMIT_SHA.slice(1)}`,
    ` ${COMMIT_SHA.slice(1)}`,
    `${COMMIT_SHA}\n`,
  ])("rejects %j", (value) => {
    expectError({ ...minimalRun(), commitSha: value }, invalid);
  });

  it("lowercases an uppercase commitSha", () => {
    const result = parseRunInput({ ...minimalRun(), commitSha: COMMIT_SHA.toUpperCase() });

    expect(result).toMatchObject({ ok: true, value: { commitSha: COMMIT_SHA } });
  });
});

describe("parseRunInput: prUrl", () => {
  it.each(["http://example.com/pull/1", "https://example.com/pull/1"])("accepts %j", (prUrl) => {
    expect(parseRunInput({ ...minimalRun(), prUrl })).toMatchObject({ ok: true, value: { prUrl } });
  });

  it.each([
    "",
    "   ",
    "example.com/pull/1",
    "ftp://example.com",
    "javascript:alert(1)",
    "HTTPS://a",
  ])("rejects the scheme of %j", (prUrl) => {
    expectError({ ...minimalRun(), prUrl }, "prUrl: must start with http:// or https://");
  });

  it.each([[null], [42]])("rejects the wrong type %j", (prUrl) => {
    expectError({ ...minimalRun(), prUrl }, "prUrl: must be a string when present");
  });

  it("accepts 500 characters and rejects 501", () => {
    const prefix = "https://";

    expectValid({ ...minimalRun(), prUrl: prefix + "a".repeat(500 - prefix.length) });
    expectError(
      { ...minimalRun(), prUrl: prefix + "a".repeat(501 - prefix.length) },
      "prUrl: must be at most 500 characters, got 501",
    );
  });
});

describe("parseRunInput: checks", () => {
  function runWithCheckCount(count: number): Record<string, unknown> {
    return { ...minimalRun(), checks: Array.from({ length: count }, minimalCheck) };
  }

  it("rejects missing checks", () => {
    expectError(without(minimalRun(), "checks"), "checks: is required");
  });

  it.each([[null], [{}], ["test"]])("rejects checks of the wrong type %j", (checks) => {
    expectError({ ...minimalRun(), checks }, "checks: must be an array");
  });

  it.each([1, 50])("accepts %i checks", (count) => {
    const result = parseRunInput(runWithCheckCount(count));

    expect(result.ok && result.value.checks).toHaveLength(count);
  });

  it.each([0, 51])("rejects %i checks", (count) => {
    expectError(runWithCheckCount(count), `checks: must hold 1 to 50 checks, got ${count}`);
  });

  it.each([[null], ["test"], [[minimalCheck()]]])("rejects the check %j", (check) => {
    expectError(runWithCheck(check), "checks[0]: must be an object");
  });

  it("names the position of the invalid check", () => {
    const checks = [minimalCheck(), { ...minimalCheck(), name: "" }];

    expectError({ ...minimalRun(), checks }, "checks[1].name: must not be blank");
  });

  it("keeps the submission order", () => {
    const names = ["c", "a", "b"];
    const checks = names.map((name) => ({ ...minimalCheck(), name }));
    const result = parseRunInput({ ...minimalRun(), checks });

    expect(result.ok && result.value.checks.map((check) => check.name)).toEqual(names);
  });
});

describe("parseRunInput: check text fields", () => {
  const fields = ["name", "command"];

  it.each(fields)("rejects a missing %s", (field) => {
    expectError(runWithCheck(without(minimalCheck(), field)), `checks[0].${field}: is required`);
  });

  it.each(fields.flatMap((field) => [42, null].map((value) => [field, value] as const)))(
    "rejects %s of the wrong type %j",
    (field, value) => {
      expectError(
        runWithCheck({ ...minimalCheck(), [field]: value }),
        `checks[0].${field}: must be a string`,
      );
    },
  );

  it.each(fields.flatMap((field) => ["", "  "].map((value) => [field, value] as const)))(
    "rejects a blank %s %j",
    (field, value) => {
      expectError(
        runWithCheck({ ...minimalCheck(), [field]: value }),
        `checks[0].${field}: must not be blank`,
      );
    },
  );

  it.each([
    ["name", 200],
    ["command", 2000],
  ] as const)("accepts %s at its limit of %i characters and rejects one over", (field, limit) => {
    expectValid(runWithCheck({ ...minimalCheck(), [field]: "a".repeat(limit) }));
    expectError(
      runWithCheck({ ...minimalCheck(), [field]: "a".repeat(limit + 1) }),
      `checks[0].${field}: must be at most ${limit} characters, got ${limit + 1}`,
    );
  });
});

describe("parseRunInput: check status", () => {
  const invalid = 'checks[0].status: must be "passed", "failed" or "skipped"';

  it.each(["passed", "failed", "skipped"])("accepts %j", (status) => {
    expectValid(runWithCheck({ ...minimalCheck(), status }));
  });

  it("rejects a missing status", () => {
    expectError(runWithCheck(without(minimalCheck(), "status")), "checks[0].status: is required");
  });

  it.each([[""], ["PASSED"], ["pending"], [1], [null]])("rejects %j", (status) => {
    expectError(runWithCheck({ ...minimalCheck(), status }), invalid);
  });
});

describe("parseRunInput: check durationMs", () => {
  const invalid =
    "checks[0].durationMs: must be a whole number of milliseconds, 0 or greater, when present";

  it.each([0, 1, 86_400_000, Number.MAX_SAFE_INTEGER])("accepts %j", (durationMs) => {
    const result = parseRunInput(runWithCheck({ ...minimalCheck(), durationMs }));

    expect(result).toMatchObject({ ok: true, value: { checks: [{ durationMs }] } });
  });

  it.each([
    [1.5],
    [Number.MAX_SAFE_INTEGER + 1],
    [-1],
    [-0.001],
    [Number.POSITIVE_INFINITY],
    [Number.NaN],
    ["5"],
    [null],
  ])("rejects %j", (durationMs) => {
    expectError(runWithCheck({ ...minimalCheck(), durationMs }), invalid);
  });

  it("rejects the Infinity that JSON.parse produces for 1e999", () => {
    const check: unknown = JSON.parse(
      '{"name":"test","status":"passed","command":"npm test","durationMs":1e999}',
    );

    expect(check).toMatchObject({ durationMs: Number.POSITIVE_INFINITY });
    expectError(runWithCheck(check), invalid);
  });
});

describe("parseRunInput: check outputTail", () => {
  function runWithOutputTail(outputTail: unknown): Record<string, unknown> {
    return runWithCheck({ ...minimalCheck(), outputTail });
  }

  function tooLong(byteLength: number): string {
    return `checks[0].outputTail: must be at most 65536 bytes as UTF-8, got ${byteLength}`;
  }

  it("accepts 65536 single-byte characters and rejects 65537", () => {
    expectValid(runWithOutputTail("a".repeat(65536)));
    expectError(runWithOutputTail("a".repeat(65537)), tooLong(65537));
  });

  it("measures multi-byte text in bytes, not characters", () => {
    // "é" is 2 bytes as UTF-8 and "€" is 3, both with a string length of 1.
    expectValid(runWithOutputTail("é".repeat(32768)));
    expectError(runWithOutputTail(`${"é".repeat(32768)}a`), tooLong(65537));
    expectError(runWithOutputTail("€".repeat(21846)), tooLong(65538));
  });

  it("accepts an empty outputTail", () => {
    expectValid(runWithOutputTail(""));
  });

  it.each([[null], [42]])("rejects the wrong type %j", (outputTail) => {
    expectError(
      runWithOutputTail(outputTail),
      "checks[0].outputTail: must be a string when present",
    );
  });
});

describe("parseRunInput: testdiff", () => {
  const report = { schemaVersion: 1, head: { commit: COMMIT_SHA }, findings: [], allowed: [] };

  it.each([
    [{ ...report, schemaVersion: 2 }, "testdiff.schemaVersion: must be the number 1"],
    [null, "testdiff: must be an object"],
    ["report", "testdiff: must be an object"],
  ])("rejects a testdiff key with the value %j", (testdiff, error) => {
    expectError({ ...minimalRun(), testdiff }, error);
  });

  it("carries the report as compact JSON text", () => {
    const result = parseRunInput({ ...minimalRun(), testdiff: report });

    expect(result).toEqual({
      ok: true,
      value: { ...minimalRun(), testdiff: JSON.stringify(report) },
    });
  });

  it("compares head.commit with the lowercased commitSha", () => {
    const run = { ...minimalRun(), commitSha: COMMIT_SHA.toUpperCase(), testdiff: report };

    expect(parseRunInput(run)).toMatchObject({ ok: true, value: { commitSha: COMMIT_SHA } });
  });
});
