import { describe, expect, it } from "vitest";
import { viewAllowed, viewFinding, viewTestdiff } from "./testdiff-view";

/** A real report from testdiff v0.2.0, as stored. */
const REAL_REPORT = `{"schemaVersion":1,"base":{"ref":"main","mergeBase":"b5d5caa314f2a8e6a121cb7c84830debb1518d68"},"head":{"commit":"88848572ec9309d597ae70d560ac81ff19e8519c"},"findings":[{"kind":"test-deleted","path":"a.test.ts","testName":"suite > deleted","basePath":"a.test.ts","baseLine":5},{"kind":"literal-changed","path":"a.test.ts","line":2,"testName":"suite > literal","matcher":"toBe","baseExpected":"1","headExpected":"2"},{"kind":"expect-count-decreased","path":"a.test.ts","line":3,"testName":"suite > count","baseCount":2,"headCount":1},{"kind":"test-disabled","path":"a.test.ts","line":4,"testName":"suite > disabled","modifier":"skip","appliedTo":"test"},{"kind":"only-added","path":"a.test.ts","line":5,"target":{"type":"test","name":"suite > only"}},{"kind":"allow-missing-reason","path":"a.test.ts","line":8,"source":"marker"},{"kind":"file-deleted","path":"b.test.ts"}],"allowed":[{"finding":{"kind":"test-deleted","path":"a.test.ts","testName":"suite > allowed deleted","basePath":"a.test.ts","baseLine":6},"reason":"replaced by another test","source":{"type":"allow-file","line":1}},{"finding":{"kind":"literal-changed","path":"a.test.ts","line":7,"testName":"suite > ok","matcher":"toBe","baseExpected":"\\"x\\"","headExpected":"\\"y\\""},"reason":"the label changed on purpose","source":{"type":"marker","path":"a.test.ts","line":6}}]}`;

const COMMIT_SHA = "88848572ec9309d597ae70d560ac81ff19e8519c";

/** One complete finding of each known kind, with the fields each one requires. */
const COMPLETE_FINDINGS: readonly Record<string, unknown>[] = [
  { kind: "file-deleted", path: "b.test.ts" },
  { kind: "test-deleted", path: "a.test.ts", testName: "t", basePath: "a.test.ts", baseLine: 5 },
  {
    kind: "test-disabled",
    path: "a.test.ts",
    line: 4,
    testName: "t",
    modifier: "skip",
    appliedTo: "test",
  },
  { kind: "only-added", path: "a.test.ts", line: 5, target: { type: "test", name: "t" } },
  {
    kind: "expect-count-decreased",
    path: "a.test.ts",
    line: 3,
    testName: "t",
    baseCount: 2,
    headCount: 1,
  },
  {
    kind: "literal-changed",
    path: "a.test.ts",
    line: 2,
    testName: "t",
    matcher: "toBe",
    baseExpected: "1",
    headExpected: "2",
  },
  { kind: "allow-missing-reason", path: "a.test.ts", line: 8, source: "marker" },
];

/** Each required field besides `kind`, by its path in the finding. */
function requiredFields(finding: Record<string, unknown>): readonly string[][] {
  return Object.entries(finding).flatMap(([name, value]): string[][] => {
    if (name === "kind") {
      return [];
    }
    if (typeof value === "object" && value !== null) {
      return [[name], ...Object.keys(value).map((inner) => [name, inner])];
    }
    return [[name]];
  });
}

function withField(
  finding: Record<string, unknown>,
  fieldPath: readonly string[],
  value: unknown,
): Record<string, unknown> {
  const [name, ...rest] = fieldPath;
  if (name === undefined) {
    return finding;
  }
  const copy = { ...finding };
  if (rest.length > 0) {
    copy[name] = withField(finding[name] as Record<string, unknown>, rest, value);
  } else if (value === undefined) {
    delete copy[name];
  } else {
    copy[name] = value;
  }
  return copy;
}

function reportWith(findings: unknown[], allowed: unknown[] = []): string {
  return JSON.stringify({ schemaVersion: 1, head: { commit: COMMIT_SHA }, findings, allowed });
}

function deeplyNested(levels: number): unknown {
  let nested: unknown = [];
  for (let level = 0; level < levels; level += 1) {
    nested = [nested];
  }
  return nested;
}

describe("viewTestdiff: the real testdiff v0.2.0 report", () => {
  it("shows every kind of finding readably", () => {
    const view = viewTestdiff(REAL_REPORT);

    expect(view.kind === "reported" && view.findings).toEqual([
      {
        form: "known",
        kind: "test-deleted",
        location: "a.test.ts",
        details: [
          { label: "Test", value: "suite > deleted" },
          { label: "Was at", value: "a.test.ts:5" },
        ],
      },
      {
        form: "known",
        kind: "literal-changed",
        location: "a.test.ts:2",
        details: [
          { label: "Test", value: "suite > literal" },
          { label: "Matcher", value: "toBe" },
          { label: "Before", value: "1" },
          { label: "After", value: "2" },
        ],
      },
      {
        form: "known",
        kind: "expect-count-decreased",
        location: "a.test.ts:3",
        details: [
          { label: "Test", value: "suite > count" },
          { label: "Count before", value: "2" },
          { label: "Count after", value: "1" },
        ],
      },
      {
        form: "known",
        kind: "test-disabled",
        location: "a.test.ts:4",
        details: [
          { label: "Test", value: "suite > disabled" },
          { label: "Modifier", value: "skip" },
          { label: "Applied to", value: "test" },
        ],
      },
      {
        form: "known",
        kind: "only-added",
        location: "a.test.ts:5",
        details: [
          { label: "Target type", value: "test" },
          { label: "Target name", value: "suite > only" },
        ],
      },
      {
        form: "known",
        kind: "allow-missing-reason",
        location: "a.test.ts:8",
        details: [{ label: "Source", value: "marker" }],
      },
      { form: "known", kind: "file-deleted", location: "b.test.ts", details: [] },
    ]);
  });

  it("shows both allowed entries with their reasons and both sources", () => {
    const view = viewTestdiff(REAL_REPORT);

    expect(view.kind === "reported" && view.allowed).toEqual([
      {
        form: "known",
        finding: {
          form: "known",
          kind: "test-deleted",
          location: "a.test.ts",
          details: [
            { label: "Test", value: "suite > allowed deleted" },
            { label: "Was at", value: "a.test.ts:6" },
          ],
        },
        reason: "replaced by another test",
        source: ".testdiff-allow, line 1",
      },
      {
        form: "known",
        finding: {
          form: "known",
          kind: "literal-changed",
          location: "a.test.ts:7",
          details: [
            { label: "Test", value: "suite > ok" },
            { label: "Matcher", value: "toBe" },
            { label: "Before", value: '"x"' },
            { label: "After", value: '"y"' },
          ],
        },
        reason: "the label changed on purpose",
        source: "marker at a.test.ts:6",
      },
    ]);
  });
});

describe("viewTestdiff: the three cases (R5)", () => {
  it("returns not submitted for NULL", () => {
    expect(viewTestdiff(null)).toEqual({ kind: "not-submitted" });
  });

  it.each(["{not json", "", "null", "[]", reportWith([]).replace('"allowed":[]', '"x":[]')])(
    "returns unreadable with the stored text for %j",
    (stored) => {
      expect(viewTestdiff(stored)).toEqual({ kind: "unreadable", stored });
    },
  );

  it("returns a report with 0 findings and 0 allowed entries", () => {
    expect(viewTestdiff(reportWith([]))).toEqual({ kind: "reported", findings: [], allowed: [] });
  });
});

describe("viewFinding: known kinds", () => {
  it.each(COMPLETE_FINDINGS.map((finding) => [finding.kind, finding] as const))(
    "shows a complete %s readably",
    (_kind, finding) => {
      expect(viewFinding(finding)).toMatchObject({ form: "known", kind: finding.kind });
    },
  );

  it.each(
    COMPLETE_FINDINGS.flatMap((finding) =>
      requiredFields(finding).map(
        (field) => [finding.kind, field.join("."), finding, field] as const,
      ),
    ),
  )("shows a %s without %s generically with its raw JSON", (_kind, _field, finding, field) => {
    const incomplete = withField(finding, field, undefined);

    expect(viewFinding(incomplete)).toMatchObject({
      form: "generic",
      kind: finding.kind,
      raw: { ok: true, value: JSON.stringify(incomplete) },
    });
  });

  it.each(
    COMPLETE_FINDINGS.flatMap((finding) =>
      requiredFields(finding).map(
        (field) => [finding.kind, field.join("."), finding, field] as const,
      ),
    ),
  )("shows a %s with %s of the wrong type generically", (_kind, _field, finding, field) => {
    const value = field.reduce<unknown>(
      (inner, name) => (inner as Record<string, unknown>)[name],
      finding,
    );
    const wrong = withField(finding, field, typeof value === "number" ? "1" : 1);

    expect(viewFinding(wrong)).toMatchObject({
      form: "generic",
      raw: { ok: true, value: JSON.stringify(wrong) },
    });
  });

  it("shows a line on a kind whose line is optional", () => {
    expect(viewFinding({ kind: "file-deleted", path: "b.test.ts", line: 3 })).toEqual({
      form: "known",
      kind: "file-deleted",
      location: "b.test.ts:3",
      details: [],
    });
  });

  it("does not show an unknown extra field of a complete known kind", () => {
    expect(viewFinding({ kind: "file-deleted", path: "b.test.ts", future: "x" })).toEqual({
      form: "known",
      kind: "file-deleted",
      location: "b.test.ts",
      details: [],
    });
  });

  it("keeps every space and line break of a value", () => {
    const finding = { ...COMPLETE_FINDINGS[5], baseExpected: "a b", headExpected: "a  b\n" };

    expect(viewFinding(finding)).toMatchObject({
      details: expect.arrayContaining([
        { label: "Before", value: "a b" },
        { label: "After", value: "a  b\n" },
      ]),
    });
  });
});

describe("viewFinding: generic findings", () => {
  it.each([[42], [null], ["file-deleted"], [[{ kind: "file-deleted", path: "a" }]], [{}]])(
    "shows the finding %j as raw JSON only",
    (finding) => {
      expect(viewFinding(finding)).toEqual({
        form: "generic",
        raw: { ok: true, value: JSON.stringify(finding) },
      });
    },
  );

  it("shows an unknown kind with its kind, path, line and raw JSON", () => {
    const finding = { kind: "kind-from-the-future", path: "a.test.ts", line: 3, extra: [1] };

    expect(viewFinding(finding)).toEqual({
      form: "generic",
      kind: "kind-from-the-future",
      location: "a.test.ts:3",
      raw: { ok: true, value: JSON.stringify(finding) },
    });
  });

  it("treats the kind __proto__ as unknown", () => {
    const finding = JSON.parse('{"kind":"__proto__","path":"a.test.ts","line":1}');

    expect(viewFinding(finding)).toEqual({
      form: "generic",
      kind: "__proto__",
      location: "a.test.ts:1",
      raw: { ok: true, value: JSON.stringify(finding) },
    });
  });

  it("shows only the kind, path and line that have the right type", () => {
    expect(viewFinding({ kind: 1, path: 2, line: 3 })).toEqual({
      form: "generic",
      location: "line 3",
      raw: { ok: true, value: '{"kind":1,"path":2,"line":3}' },
    });
    expect(viewFinding({ kind: "x", path: "a.ts", line: "3" })).toMatchObject({
      form: "generic",
      kind: "x",
      location: "a.ts",
    });
  });

  it("writes raw JSON compactly", () => {
    const finding = { kind: "x", nested: { list: [1, 2] } };

    expect(viewFinding(finding)).toMatchObject({
      raw: { ok: true, value: '{"kind":"x","nested":{"list":[1,2]}}' },
    });
  });

  it("does not throw on a value nested 100000 levels deep", () => {
    const nested = deeplyNested(100000);

    expect(viewFinding(nested)).toEqual({
      form: "generic",
      raw: { ok: false, error: "This value is nested too deeply to show." },
    });
    expect(viewAllowed({ finding: nested, reason: "r", source: {} })).toEqual({
      form: "raw",
      raw: { ok: false, error: "This value is nested too deeply to show." },
    });
  });
});

describe("viewAllowed", () => {
  const finding = { kind: "file-deleted", path: "b.test.ts" };
  const source = { type: "allow-file", line: 1 };

  it("shows a generic finding of an allowed entry with its raw JSON", () => {
    expect(viewAllowed({ finding: { kind: "new" }, reason: "why", source })).toEqual({
      form: "known",
      finding: { form: "generic", kind: "new", raw: { ok: true, value: '{"kind":"new"}' } },
      reason: "why",
      source: ".testdiff-allow, line 1",
    });
  });

  it.each([
    ["a number", 42],
    ["null", null],
    ["a string", "entry"],
    ["an array", [{ finding, reason: "why", source }]],
    ["no finding", { reason: "why", source }],
    ["a finding that is not an object", { finding: "file-deleted", reason: "why", source }],
    ["no reason", { finding, source }],
    ["an empty reason", { finding, reason: "", source }],
    ["a reason of only spaces", { finding, reason: "  \n", source }],
    ["a reason that is not a string", { finding, reason: 1, source }],
    ["no source", { finding, reason: "why" }],
    ["an unknown source type", { finding, reason: "why", source: { type: "comment", line: 1 } }],
    ["a source without a line", { finding, reason: "why", source: { type: "allow-file" } }],
    ["a marker without a path", { finding, reason: "why", source: { type: "marker", line: 1 } }],
    ["a source that is a string", { finding, reason: "why", source: "marker" }],
  ])("shows an entry with %s as raw JSON", (_case, entry) => {
    expect(viewAllowed(entry)).toEqual({
      form: "raw",
      raw: { ok: true, value: JSON.stringify(entry) },
    });
  });
});
