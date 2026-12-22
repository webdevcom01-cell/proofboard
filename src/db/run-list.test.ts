import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunFilter, RunStatus } from "@/domain/run-filter";
import type { CheckStatus } from "@/domain/run-input";
import { createTempDirectory, removeTempDirectory } from "@/testing/temp-dir";
import { type DatabaseConnection, openDatabase } from "./connection";
import { listRepos, listRuns } from "./run-list";
import { insertRun } from "./runs";

const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";
const ALL: RunFilter = { status: "all", repo: undefined };

type SeedRun = {
  readonly id: string;
  /** Minutes after 10:00, so a larger number is a newer run. */
  readonly minute: number;
  readonly repo?: string;
  readonly branch?: string;
  readonly status?: RunStatus;
  readonly checks?: readonly CheckStatus[];
  /** Compact report JSON, as ingest stores it. */
  readonly testdiff?: string;
  readonly screenshots?: number;
};

let dataDirectory: string;
let database: DatabaseConnection;

function createdAt(minute: number): string {
  return `2026-12-21T10:${String(minute).padStart(2, "0")}:00.000Z`;
}

/** Inserts in the given order, so a later seed has the larger rowid. */
function seed(...runs: readonly SeedRun[]): void {
  // Decided runs are set up with SQL: the decision endpoint comes in Slice 7.
  const decide = database.prepare("UPDATE runs SET status = ?, decided_at = ? WHERE id = ?");
  for (const run of runs) {
    insertRun(database, {
      id: run.id,
      createdAt: createdAt(run.minute),
      repo: run.repo ?? "proofboard",
      branch: run.branch ?? "main",
      commitSha: COMMIT_SHA,
      title: `Title of ${run.id}`,
      checks: (run.checks ?? ["passed"]).map((status, position) => ({
        id: `${run.id}-check-${position}`,
        name: `check ${position}`,
        status,
        command: "npm test",
      })),
      testdiff: run.testdiff,
      artifacts: Array.from({ length: run.screenshots ?? 0 }, (_, position) => ({
        id: `${run.id}-artifact-${position}`,
        originalName: `${position}.png`,
        mimeType: "image/png",
        sizeBytes: 8,
        sha256: "0".repeat(64),
      })),
    });
    if (run.status !== undefined && run.status !== "pending") {
      decide.run(run.status, createdAt(run.minute), run.id);
    }
  }
}

function listedIds(filter: RunFilter = ALL): string[] {
  return listRuns(database, filter).map((run) => run.id);
}

function supersededIds(filter: RunFilter = ALL): string[] {
  return listRuns(database, filter)
    .filter((run) => run.superseded)
    .map((run) => run.id);
}

beforeEach(() => {
  dataDirectory = createTempDirectory();
  database = openDatabase(dataDirectory);
});

afterEach(() => {
  database.close();
  removeTempDirectory(dataDirectory);
});

describe("listRuns: rows", () => {
  it("returns nothing for an empty database", () => {
    expect(listRuns(database, ALL)).toEqual([]);
  });

  it("returns the listed fields of a run", () => {
    seed({ id: "run-1", minute: 0, repo: "testdiff", branch: "feat/x", checks: ["failed"] });

    expect(listRuns(database, ALL)).toEqual([
      {
        id: "run-1",
        repo: "testdiff",
        branch: "feat/x",
        commitSha: COMMIT_SHA,
        title: "Title of run-1",
        status: "pending",
        failedChecks: 1,
        testdiff: { kind: "not-submitted" },
        screenshots: 0,
        superseded: false,
      },
    ]);
  });

  it("counts only the failed checks of each run, including 0", () => {
    seed(
      { id: "none", minute: 0, branch: "a", checks: ["passed", "skipped"] },
      { id: "one", minute: 1, branch: "b", checks: ["passed", "failed", "skipped"] },
      { id: "three", minute: 2, branch: "c", checks: ["failed", "failed", "passed", "failed"] },
    );

    const counts = listRuns(database, ALL).map((run) => [run.id, run.failedChecks]);

    expect(counts).toEqual([
      ["three", 3],
      ["one", 1],
      ["none", 0],
    ]);
  });
});

describe("listRuns: screenshots", () => {
  it("counts the screenshots of each run, including 0", () => {
    seed(
      { id: "none", minute: 0, branch: "a" },
      { id: "two", minute: 1, branch: "b", screenshots: 2 },
      { id: "twenty", minute: 2, branch: "c", screenshots: 20 },
    );

    expect(listRuns(database, ALL).map((run) => [run.id, run.screenshots])).toEqual([
      ["twenty", 20],
      ["two", 2],
      ["none", 0],
    ]);
  });
});

describe("listRuns: testdiff (R5)", () => {
  function report(findings: readonly unknown[], allowed: readonly unknown[]): string {
    return JSON.stringify({ schemaVersion: 1, head: { commit: COMMIT_SHA }, findings, allowed });
  }

  function storedTestdiff(id: string): unknown {
    return database.prepare("SELECT testdiff FROM runs WHERE id = ?").pluck().get(id);
  }

  it("stores the report text unchanged and NULL without a report", () => {
    const text = report([{ kind: "test-deleted", note: "é €" }], []);
    seed({ id: "with", minute: 0, testdiff: text }, { id: "without", minute: 1, branch: "b" });

    expect(storedTestdiff("with")).toBe(text);
    expect(storedTestdiff("without")).toBeNull();
  });

  it("keeps not submitted distinct from 0 findings", () => {
    seed(
      { id: "empty", minute: 0, branch: "a", testdiff: report([], []) },
      { id: "none", minute: 1, branch: "b" },
      { id: "some", minute: 2, branch: "c", testdiff: report([{}, {}], [{}]) },
    );

    expect(listRuns(database, ALL).map((run) => [run.id, run.testdiff])).toEqual([
      ["some", { kind: "reported", findings: 2, allowed: 1 }],
      ["none", { kind: "not-submitted" }],
      ["empty", { kind: "reported", findings: 0, allowed: 0 }],
    ]);
  });

  it("counts a stored report with 3000 nesting levels", () => {
    const deep = `${"[".repeat(3000)}${"]".repeat(3000)}`;
    const text = report([], []).replace('"findings":[]', `"findings":[${deep},{}]`);
    seed({ id: "deep", minute: 0, testdiff: text });

    expect(listRuns(database, ALL)[0]?.testdiff).toEqual({
      kind: "reported",
      findings: 2,
      allowed: 0,
    });
  });

  it("marks an unreadable report without breaking the other rows", () => {
    seed(
      { id: "broken", minute: 0, branch: "a", testdiff: report([], []) },
      { id: "fine", minute: 1, branch: "b", testdiff: report([{}], []) },
    );
    database.prepare("UPDATE runs SET testdiff = ? WHERE id = ?").run("{not json", "broken");

    expect(listRuns(database, ALL).map((run) => [run.id, run.testdiff])).toEqual([
      ["fine", { kind: "reported", findings: 1, allowed: 0 }],
      ["broken", { kind: "unreadable" }],
    ]);
  });
});

describe("listRuns: order and limit", () => {
  it("lists the newest run first, whatever the insertion order", () => {
    seed({ id: "middle", minute: 5 }, { id: "newest", minute: 9 }, { id: "oldest", minute: 1 });

    expect(listedIds()).toEqual(["newest", "middle", "oldest"]);
  });

  it("orders runs with the same created_at by insertion, last inserted first", () => {
    // The ids sort against the insertion order, so ordering by id would fail.
    seed({ id: "c", minute: 0 }, { id: "a", minute: 0 }, { id: "b", minute: 0 });

    expect(listedIds()).toEqual(["b", "a", "c"]);
  });

  it("returns the newest 100 of 101 runs", () => {
    seed(...Array.from({ length: 101 }, (_, index) => ({ id: `run-${index}`, minute: 0 })));

    const ids = listedIds();

    expect(ids).toHaveLength(100);
    expect(ids[0]).toBe("run-100");
    expect(ids[99]).toBe("run-1");
  });
});

describe("listRuns: superseded (R3)", () => {
  it("marks the older pending run when the newer run is pending", () => {
    seed({ id: "older", minute: 0 }, { id: "newer", minute: 1 });

    expect(supersededIds()).toEqual(["older"]);
  });

  it.each(["approved", "needs-fix"] as const)(
    "marks the older pending run when the newer run is %s",
    (status) => {
      seed({ id: "older", minute: 0 }, { id: "newer", minute: 1, status });

      expect(supersededIds()).toEqual(["older"]);
    },
  );

  it("marks every pending run but the newest of a branch", () => {
    seed({ id: "first", minute: 0 }, { id: "second", minute: 1 }, { id: "third", minute: 2 });

    expect(supersededIds()).toEqual(["second", "first"]);
  });

  it("breaks a tie in created_at by insertion order", () => {
    seed({ id: "inserted-first", minute: 0 }, { id: "inserted-last", minute: 0 });

    expect(supersededIds()).toEqual(["inserted-first"]);
  });

  it("compares created_at before the insertion order", () => {
    seed({ id: "newer", minute: 1 }, { id: "older-inserted-last", minute: 0 });

    expect(supersededIds()).toEqual(["older-inserted-last"]);
  });

  it("does not mark a run because of another branch", () => {
    seed({ id: "older", minute: 0, branch: "main" }, { id: "newer", minute: 1, branch: "feat/x" });

    expect(supersededIds()).toEqual([]);
  });

  it("does not mark a run because of another repo", () => {
    seed(
      { id: "older", minute: 0, repo: "proofboard" },
      { id: "newer", minute: 1, repo: "testdiff" },
    );

    expect(supersededIds()).toEqual([]);
  });

  it.each(["approved", "needs-fix"] as const)("never marks a %s run", (status) => {
    seed({ id: "decided", minute: 0, status }, { id: "newer", minute: 1 });

    expect(supersededIds()).toEqual([]);
  });

  it("marks a run whose newer run the status filter leaves out", () => {
    seed({ id: "older", minute: 0 }, { id: "newer", minute: 1, status: "approved" });

    expect(listedIds({ status: "pending", repo: undefined })).toEqual(["older"]);
    expect(supersededIds({ status: "pending", repo: undefined })).toEqual(["older"]);
  });

  it("marks a run whose newer run is beyond the 100 listed rows", () => {
    seed(
      { id: "older", minute: 0, repo: "quiet" },
      { id: "newer", minute: 1, repo: "quiet", status: "approved" },
      ...Array.from({ length: 100 }, (_, index) => ({
        id: `busy-${index}`,
        minute: 2,
        repo: "busy",
        branch: `branch-${index}`,
      })),
    );

    expect(listedIds()).not.toContain("newer");
    expect(supersededIds({ status: "pending", repo: "quiet" })).toEqual(["older"]);
  });
});

describe("listRuns: filters", () => {
  beforeEach(() => {
    seed(
      { id: "board-pending", minute: 0, repo: "proofboard", branch: "a" },
      { id: "board-approved", minute: 1, repo: "proofboard", branch: "b", status: "approved" },
      { id: "board-needs-fix", minute: 2, repo: "proofboard", branch: "c", status: "needs-fix" },
      { id: "diff-pending", minute: 3, repo: "testdiff", branch: "a" },
      { id: "diff-approved", minute: 4, repo: "testdiff", branch: "b", status: "approved" },
    );
  });

  it.each([
    ["pending", ["diff-pending", "board-pending"]],
    ["approved", ["diff-approved", "board-approved"]],
    ["needs-fix", ["board-needs-fix"]],
    [
      "all",
      ["diff-approved", "diff-pending", "board-needs-fix", "board-approved", "board-pending"],
    ],
  ] as const)("filters by the status %s", (status, expected) => {
    expect(listedIds({ status, repo: undefined })).toEqual(expected);
  });

  it("filters by repo", () => {
    expect(listedIds({ status: "all", repo: "testdiff" })).toEqual([
      "diff-approved",
      "diff-pending",
    ]);
  });

  it("filters by repo and status together", () => {
    expect(listedIds({ status: "approved", repo: "proofboard" })).toEqual(["board-approved"]);
    expect(listedIds({ status: "needs-fix", repo: "testdiff" })).toEqual([]);
  });

  it.each(["Proofboard", "proof", "proofboard ", "%", "' OR 1=1 --"])(
    "matches the repo %j exactly and as data",
    (repo) => {
      expect(listedIds({ status: "all", repo })).toEqual([]);
    },
  );
});

describe("listRepos", () => {
  it("returns nothing for an empty database", () => {
    expect(listRepos(database)).toEqual([]);
  });

  it("returns each repo once, sorted", () => {
    seed(
      { id: "run-1", minute: 0, repo: "testdiff" },
      { id: "run-2", minute: 1, repo: "proofboard" },
      { id: "run-3", minute: 2, repo: "testdiff", status: "approved" },
      { id: "run-4", minute: 3, repo: "agent-kit" },
    );

    expect(listRepos(database)).toEqual(["agent-kit", "proofboard", "testdiff"]);
  });
});
