import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTempDirectory, removeTempDirectory } from "@/testing/temp-dir";
import { type DatabaseConnection, openDatabase } from "./connection";
import { saveDecision } from "./decisions";
import { findRunDetail } from "./run-detail";
import { insertRun, type NewArtifact, type NewCheck, type NewRun } from "./runs";

const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";

let dataDirectory: string;
let database: DatabaseConnection;

function check(id: string, overrides: Partial<NewCheck> = {}): NewCheck {
  return { id, name: `name of ${id}`, status: "passed", command: "npm test", ...overrides };
}

function artifact(id: string): NewArtifact {
  return {
    id,
    originalName: `${id}.png`,
    mimeType: "image/png",
    sizeBytes: 8,
    sha256: "0".repeat(64),
  };
}

/** A run with one check and no screenshots; `overrides` replaces any field. */
function seedRun(id: string, overrides: Partial<NewRun> = {}): void {
  insertRun(database, {
    id,
    createdAt: "2026-12-22T01:02:03.456Z",
    repo: "proofboard",
    branch: "main",
    commitSha: COMMIT_SHA,
    title: `Title of ${id}`,
    checks: [check(`${id}-check`)],
    artifacts: [],
    ...overrides,
  });
}

beforeEach(() => {
  dataDirectory = createTempDirectory();
  database = openDatabase(dataDirectory);
});

afterEach(() => {
  database.close();
  removeTempDirectory(dataDirectory);
});

describe("findRunDetail: fields", () => {
  it("returns every field of a run, its checks and its screenshots", () => {
    const report = JSON.stringify({
      schemaVersion: 1,
      head: { commit: COMMIT_SHA },
      findings: [{}, {}],
      allowed: [{}],
    });
    seedRun("run-1", {
      repo: "testdiff",
      branch: "feat/x",
      prUrl: "https://github.com/o/r/pull/1",
      testdiff: report,
      checks: [
        check("check-a", {
          name: "unit",
          status: "failed",
          command: "npm\ntest",
          durationMs: 1234,
          outputTail: "line 1\nline 2",
        }),
      ],
      artifacts: [artifact("shot-a")],
    });

    expect(findRunDetail(database, "run-1")).toEqual({
      id: "run-1",
      repo: "testdiff",
      branch: "feat/x",
      commitSha: COMMIT_SHA,
      title: "Title of run-1",
      prUrl: "https://github.com/o/r/pull/1",
      status: "pending",
      createdAt: "2026-12-22T01:02:03.456Z",
      evidence: {
        failedChecks: 1,
        testdiff: { kind: "reported", findings: 2, allowed: 1 },
      },
      superseded: false,
      testdiff: {
        kind: "reported",
        findings: [
          { form: "generic", raw: { ok: true, value: "{}" } },
          { form: "generic", raw: { ok: true, value: "{}" } },
        ],
        allowed: [{ form: "raw", raw: { ok: true, value: "{}" } }],
      },
      checks: [
        {
          name: "unit",
          status: "failed",
          command: "npm\ntest",
          durationMs: 1234,
          outputTail: "line 1\nline 2",
        },
      ],
      screenshots: [{ id: "shot-a", originalName: "shot-a.png" }],
    });
  });

  it("leaves absent optional fields undefined", () => {
    seedRun("run-1");

    const run = findRunDetail(database, "run-1");

    expect(run?.prUrl).toBeUndefined();
    expect(run?.testdiff).toEqual({ kind: "not-submitted" });
    expect(run?.checks).toEqual([
      { name: "name of run-1-check", status: "passed", command: "npm test" },
    ]);
    expect(run?.checks[0]).not.toHaveProperty("durationMs");
    expect(run?.checks[0]).not.toHaveProperty("outputTail");
    expect(run?.screenshots).toEqual([]);
  });

  it("keeps an empty output and a duration of 0 apart from absent ones", () => {
    seedRun("run-1", {
      checks: [check("empty", { outputTail: "", durationMs: 0 }), check("absent")],
    });

    const [empty, absent] = findRunDetail(database, "run-1")?.checks ?? [];

    expect(empty?.outputTail).toBe("");
    expect(empty?.durationMs).toBe(0);
    expect(absent).not.toHaveProperty("outputTail");
    expect(absent).not.toHaveProperty("durationMs");
  });

  // testdiff-allow: the run query returns the report, not only its counts
  it("marks an unreadable stored report", () => {
    seedRun("run-1");
    database.prepare("UPDATE runs SET testdiff = ? WHERE id = ?").run("{not json", "run-1");

    expect(findRunDetail(database, "run-1")?.testdiff).toEqual({
      kind: "unreadable",
      stored: "{not json",
    });
  });

  it("includes only the checks and screenshots of the requested run", () => {
    seedRun("mine", { checks: [check("mine-check")], artifacts: [artifact("mine-shot")] });
    seedRun("other", {
      branch: "other",
      checks: [check("other-check")],
      artifacts: [artifact("other-shot")],
    });

    const run = findRunDetail(database, "mine");

    expect(run?.checks.map((item) => item.name)).toEqual(["name of mine-check"]);
    expect(run?.screenshots.map((item) => item.id)).toEqual(["mine-shot"]);
  });

  it.each(["no-such-run", "", "..", "' OR 1=1 --", "RUN-1"])(
    "returns undefined for the unknown id %j",
    (id) => {
      seedRun("run-1");

      expect(findRunDetail(database, id)).toBeUndefined();
    },
  );
});

describe("findRunDetail: decision", () => {
  it("returns the note exactly as stored and the time of a decided run", () => {
    seedRun("run-1");
    const note = "  Fix the test:\n\tit  waits too long ";
    saveDecision(database, "run-1", {
      status: "needs-fix",
      note,
      decidedAt: "2026-12-22T05:06:07.890Z",
    });

    const run = findRunDetail(database, "run-1");

    expect(run?.status).toBe("needs-fix");
    expect(run?.decisionNote).toBe(note);
    expect(run?.decidedAt).toBe("2026-12-22T05:06:07.890Z");
  });

  it("has no note for a decision without one", () => {
    seedRun("run-1");
    saveDecision(database, "run-1", { status: "approved", decidedAt: "2026-12-22T05:06:07.890Z" });

    const run = findRunDetail(database, "run-1");

    expect(run?.decidedAt).toBe("2026-12-22T05:06:07.890Z");
    expect(run).not.toHaveProperty("decisionNote");
  });

  it("has neither a note nor a time for a pending run", () => {
    seedRun("run-1");

    const run = findRunDetail(database, "run-1");

    expect(run).not.toHaveProperty("decisionNote");
    expect(run).not.toHaveProperty("decidedAt");
  });
});

describe("findRunDetail: evidence", () => {
  it("counts only this run's failed checks", () => {
    seedRun("mine", {
      checks: [
        check("mine-failed-1", { status: "failed" }),
        check("mine-passed"),
        check("mine-skipped", { status: "skipped" }),
        check("mine-failed-2", { status: "failed" }),
      ],
    });
    seedRun("other", { branch: "other", checks: [check("other-failed", { status: "failed" })] });

    expect(findRunDetail(database, "mine")?.evidence).toEqual({
      failedChecks: 2,
      testdiff: { kind: "not-submitted" },
    });
  });

  it("reads an unreadable stored report as unreadable", () => {
    seedRun("run-1");
    database.prepare("UPDATE runs SET testdiff = ? WHERE id = ?").run("{not json", "run-1");

    expect(findRunDetail(database, "run-1")?.evidence).toEqual({
      failedChecks: 0,
      testdiff: { kind: "unreadable" },
    });
  });
});

describe("findRunDetail: order", () => {
  it("orders checks and screenshots by position, not by insertion", () => {
    seedRun("run-1", {
      checks: [check("first"), check("second"), check("third")],
      artifacts: [artifact("shot-first"), artifact("shot-second"), artifact("shot-third")],
    });
    // Reverse the stored positions, so ordering by rowid gives the wrong order.
    database.prepare("UPDATE checks SET position = 2 - position WHERE run_id = ?").run("run-1");
    database.prepare("UPDATE artifacts SET position = 2 - position WHERE run_id = ?").run("run-1");

    const run = findRunDetail(database, "run-1");

    expect(run?.checks.map((item) => item.name)).toEqual([
      "name of third",
      "name of second",
      "name of first",
    ]);
    expect(run?.screenshots.map((item) => item.id)).toEqual([
      "shot-third",
      "shot-second",
      "shot-first",
    ]);
  });
});

describe("findRunDetail: superseded (R3)", () => {
  function supersededOf(id: string): boolean | undefined {
    return findRunDetail(database, id)?.superseded;
  }

  it("marks an older pending run, not the newer run", () => {
    seedRun("older", { createdAt: "2026-12-22T10:00:00.000Z" });
    seedRun("newer", { createdAt: "2026-12-22T10:01:00.000Z" });

    expect(supersededOf("older")).toBe(true);
    expect(supersededOf("newer")).toBe(false);
  });

  it("does not mark a decided run", () => {
    seedRun("decided", { createdAt: "2026-12-22T10:00:00.000Z" });
    seedRun("newer", { createdAt: "2026-12-22T10:01:00.000Z" });
    // Set with SQL: only the status matters here.
    database.prepare("UPDATE runs SET status = 'approved' WHERE id = ?").run("decided");

    expect(findRunDetail(database, "decided")?.status).toBe("approved");
    expect(supersededOf("decided")).toBe(false);
  });

  it("does not mark a run because of another branch", () => {
    seedRun("older", { createdAt: "2026-12-22T10:00:00.000Z", branch: "main" });
    seedRun("newer", { createdAt: "2026-12-22T10:01:00.000Z", branch: "feat/x" });

    expect(supersededOf("older")).toBe(false);
  });
});
