import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTempDirectory, pathExists, removeTempDirectory } from "@/testing/temp-dir";
import { closeDatabase, type DatabaseConnection, getDatabase, openDatabase } from "./connection";
import { insertRun, type NewArtifact, type NewRun } from "./runs";
import { SCHEMA_VERSION } from "./schema";

const DATA_DIRECTORY_VARIABLE = "PROOFBOARD_DATA_DIR";

let dataDirectory: string;
const opened: DatabaseConnection[] = [];

function open(directory: string = dataDirectory): DatabaseConnection {
  const database = openDatabase(directory);
  opened.push(database);
  return database;
}

function schemaNames(database: DatabaseConnection, type: "table" | "index"): unknown[] {
  return database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .pluck()
    .all(type);
}

function sampleRun(id: string): NewRun {
  return {
    id,
    createdAt: "2026-12-21T10:00:00.000Z",
    repo: "proofboard",
    branch: "main",
    commitSha: "0123456789abcdef0123456789abcdef01234567",
    title: "Add ingest",
    checks: [
      { id: `${id}-check-0`, name: "test", status: "passed", command: "npm test" },
      { id: `${id}-check-1`, name: "lint", status: "failed", command: "npm run lint" },
    ],
    artifacts: [],
  };
}

function sampleArtifact(id: string, originalName: string): NewArtifact {
  return {
    id,
    originalName,
    mimeType: "image/png",
    sizeBytes: 3,
    sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  };
}

beforeEach(() => {
  dataDirectory = createTempDirectory();
});

afterEach(() => {
  closeDatabase();
  for (const database of opened.splice(0)) {
    database.close();
  }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  removeTempDirectory(dataDirectory);
});

describe("openDatabase", () => {
  it("creates proofboard.db with all tables and indexes", () => {
    const database = open();

    expect(pathExists(path.join(dataDirectory, "proofboard.db"))).toBe(true);
    expect(schemaNames(database, "table")).toEqual(["artifacts", "checks", "runs"]);
    // testdiff-allow: the schema gained indexes on checks and artifacts by run
    expect(schemaNames(database, "index")).toEqual([
      "artifacts_run_position",
      "checks_run_position",
      "runs_repo_branch_created",
      "runs_status_created",
    ]);
  });

  it("sets user_version to the schema version", () => {
    expect(open().pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
  });

  it("turns foreign_keys on, so a check without its run is refused", () => {
    const database = open();
    const insertOrphan = database.prepare(
      "INSERT INTO checks (id, run_id, position, name, status, command) VALUES ('c', 'no-run', 0, 'test', 'passed', 'npm test')",
    );

    expect(database.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(() => insertOrphan.run()).toThrow("FOREIGN KEY constraint failed");
  });

  it("keeps the data when the database is reopened", () => {
    const first = open();
    insertRun(first, sampleRun("run-1"));
    first.close();

    const second = open();

    expect(second.prepare("SELECT id FROM runs").pluck().all()).toEqual(["run-1"]);
    expect(second.prepare("SELECT count(*) FROM checks").pluck().get()).toBe(2);
    expect(second.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
  });

  it("throws when user_version is newer than the code knows", () => {
    const database = open();
    database.pragma(`user_version = ${SCHEMA_VERSION + 1}`);
    database.close();

    expect(() => open()).toThrow(
      `The database has schema version ${SCHEMA_VERSION + 1}, but this code knows only version ${SCHEMA_VERSION}.`,
    );
  });

  it("closes the connection when the open fails after connecting", () => {
    const database = open();
    database.pragma(`user_version = ${SCHEMA_VERSION + 1}`);
    database.close();
    const close = vi.spyOn(Database.prototype, "close");

    expect(() => open()).toThrow("The database has schema version");
    expect(close).toHaveBeenCalledOnce();
  });

  it("throws for a missing directory and does not create it", () => {
    const missing = path.join(dataDirectory, "missing");

    expect(() => open(missing)).toThrow(
      `Cannot open proofboard.db in the data directory "${missing}". The directory must already exist and be writable.`,
    );
    expect(pathExists(missing)).toBe(false);
  });
});

describe("insertRun", () => {
  it("stores the run and its checks with positions in submission order", () => {
    const database = open();
    const run: NewRun = {
      ...sampleRun("run-1"),
      prUrl: "https://example.com/pull/1",
      checks: [
        { id: "b", name: "second in id order", status: "passed", command: "npm test" },
        {
          id: "a",
          name: "lint",
          status: "failed",
          command: "npm run lint",
          durationMs: 1200,
          outputTail: "1 error",
        },
      ],
    };

    insertRun(database, run);

    expect(database.prepare("SELECT * FROM runs").all()).toEqual([
      {
        id: "run-1",
        repo: "proofboard",
        branch: "main",
        commit_sha: "0123456789abcdef0123456789abcdef01234567",
        title: "Add ingest",
        pr_url: "https://example.com/pull/1",
        testdiff: null,
        status: "pending",
        decision_note: null,
        decided_at: null,
        created_at: "2026-12-21T10:00:00.000Z",
      },
    ]);
    expect(database.prepare("SELECT * FROM checks ORDER BY position").all()).toEqual([
      {
        id: "b",
        run_id: "run-1",
        position: 0,
        name: "second in id order",
        status: "passed",
        command: "npm test",
        duration_ms: null,
        output_tail: null,
      },
      {
        id: "a",
        run_id: "run-1",
        position: 1,
        name: "lint",
        status: "failed",
        command: "npm run lint",
        duration_ms: 1200,
        output_tail: "1 error",
      },
    ]);
  });

  it("stores the artifact rows with positions in submission order", () => {
    const database = open();
    const run: NewRun = {
      ...sampleRun("run-1"),
      artifacts: [
        sampleArtifact("z", "second.png"),
        {
          id: "a",
          originalName: " ../shot 2.webp ",
          mimeType: "image/webp",
          sizeBytes: 10485760,
          sha256: "0".repeat(64),
        },
      ],
    };

    insertRun(database, run);

    expect(database.prepare("SELECT * FROM artifacts ORDER BY position").all()).toEqual([
      {
        id: "z",
        run_id: "run-1",
        position: 0,
        original_name: "second.png",
        mime_type: "image/png",
        size_bytes: 3,
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      },
      {
        id: "a",
        run_id: "run-1",
        position: 1,
        original_name: " ../shot 2.webp ",
        mime_type: "image/webp",
        size_bytes: 10485760,
        sha256: "0000000000000000000000000000000000000000000000000000000000000000",
      },
    ]);
  });

  it("leaves no run, check or artifact when an artifact row fails (R9)", () => {
    const database = open();
    // ABORT undoes only the failing statement, so a missing transaction would
    // leave the run, its checks and the first artifact behind.
    database.exec(
      `CREATE TRIGGER fail_second_artifact BEFORE INSERT ON artifacts WHEN NEW.position = 1
       BEGIN SELECT RAISE(ABORT, 'forced failure'); END`,
    );
    const run: NewRun = {
      ...sampleRun("run-1"),
      artifacts: [sampleArtifact("first", "a.png"), sampleArtifact("second", "b.png")],
    };

    expect(() => insertRun(database, run)).toThrow("forced failure");
    expect(database.prepare("SELECT count(*) FROM runs").pluck().get()).toBe(0);
    expect(database.prepare("SELECT count(*) FROM checks").pluck().get()).toBe(0);
    expect(database.prepare("SELECT count(*) FROM artifacts").pluck().get()).toBe(0);
  });

  it("stores text that looks like SQL as plain data", () => {
    const database = open();
    const title = "'); DROP TABLE runs; --";

    insertRun(database, { ...sampleRun("run-1"), title });

    expect(database.prepare("SELECT title FROM runs").pluck().all()).toEqual([title]);
  });
});

describe("getDatabase", () => {
  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["blank", "   "],
  ])("throws when the variable is %s", (_case, value) => {
    vi.stubEnv(DATA_DIRECTORY_VARIABLE, value);

    expect(() => getDatabase()).toThrow("PROOFBOARD_DATA_DIR is not set.");
  });

  it("throws when the directory does not exist", () => {
    const missing = path.join(dataDirectory, "missing");
    vi.stubEnv(DATA_DIRECTORY_VARIABLE, missing);

    expect(() => getDatabase()).toThrow(`Cannot open proofboard.db in the data directory`);
    expect(pathExists(missing)).toBe(false);
  });

  it("reuses one connection", () => {
    vi.stubEnv(DATA_DIRECTORY_VARIABLE, dataDirectory);

    expect(getDatabase()).toBe(getDatabase());
  });

  it("does not cache a failed open", () => {
    vi.stubEnv(DATA_DIRECTORY_VARIABLE, path.join(dataDirectory, "missing"));
    expect(() => getDatabase()).toThrow();

    vi.stubEnv(DATA_DIRECTORY_VARIABLE, dataDirectory);

    expect(schemaNames(getDatabase(), "table")).toContain("runs");
  });

  it("opens the new directory after closeDatabase", () => {
    const otherDirectory = createTempDirectory();
    try {
      vi.stubEnv(DATA_DIRECTORY_VARIABLE, dataDirectory);
      const first = getDatabase();
      insertRun(first, sampleRun("run-1"));

      closeDatabase();
      vi.stubEnv(DATA_DIRECTORY_VARIABLE, otherDirectory);
      const second = getDatabase();

      expect(first.open).toBe(false);
      expect(second.prepare("SELECT count(*) FROM runs").pluck().get()).toBe(0);
    } finally {
      closeDatabase();
      removeTempDirectory(otherDirectory);
    }
  });
});
