import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as submit } from "@/app/api/runs/route";
import { closeDatabase, getDatabase } from "@/db/connection";
import { createTempDirectory, pathExists, removeTempDirectory } from "@/testing/temp-dir";
import * as routeModule from "./route";

const { POST } = routeModule;

const RUNS_URL = "http://127.0.0.1:3000/api/runs";
const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";
const UNKNOWN_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const FIRST_TIME = "2026-12-22T10:00:00.000Z";
const SECOND_TIME = "2026-12-22T11:30:00.000Z";
const NOT_FOUND = '{"error":{"code":"not_found"}}';
const INTERNAL = '{"error":{"code":"internal"}}';
const NOTE_REQUIRED =
  "note: is required for needs-fix, and to approve a run with a failed check, a testdiff finding or an unreadable testdiff report";

type CheckStatus = "passed" | "failed" | "skipped";

interface RunOptions {
  readonly branch?: string;
  readonly checks?: readonly CheckStatus[];
  readonly testdiff?: { readonly findings: unknown[]; readonly allowed: unknown[] };
}

interface DecisionRow {
  readonly status: string;
  readonly decision_note: string | null;
  readonly decided_at: string | null;
}

let dataDirectory: string;

/** Submits a run through the real ingest, with one screenshot, and returns its id. */
async function submitRun(options: RunOptions = {}): Promise<string> {
  const run = {
    repo: "proofboard",
    branch: options.branch ?? `feat/${crypto.randomUUID()}`,
    commitSha: COMMIT_SHA,
    title: "Decide a run",
    prUrl: "https://github.com/webdevcom01-cell/proofboard/pull/1",
    checks: (options.checks ?? ["passed"]).map((status, index) => ({
      name: `check ${index}`,
      status,
      command: "npm test",
    })),
    ...(options.testdiff && {
      testdiff: { schemaVersion: 1, head: { commit: COMMIT_SHA }, ...options.testdiff },
    }),
  };
  const formData = new FormData();
  formData.append("run", JSON.stringify(run));
  formData.append("screenshot", new File([PNG], "shot.png"));
  const response = await submit(new Request(RUNS_URL, { method: "POST", body: formData }));
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

function decide(
  id: string,
  body: unknown,
  contentType: string | null = "application/json",
): Promise<Response> {
  const headers = new Headers();
  if (contentType !== null) {
    headers.set("content-type", contentType);
  }
  return POST(
    new Request(`http://127.0.0.1:3000/api/runs/${encodeURIComponent(id)}/decision`, {
      method: "POST",
      headers,
      // Bytes, not a string: a string body would add `text/plain` on its own.
      body: new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body)),
    }),
    { params: Promise.resolve({ id }) },
  );
}

/** Every row of every table, so any change anywhere shows. */
function snapshot(): Record<string, unknown[]> {
  const database = getDatabase();
  return Object.fromEntries(
    ["runs", "checks", "artifacts"].map((table) => [
      table,
      database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    ]),
  );
}

function decisionOf(id: string): DecisionRow | undefined {
  return getDatabase()
    .prepare<[string], DecisionRow>(
      "SELECT status, decision_note, decided_at FROM runs WHERE id = ?",
    )
    .get(id);
}

async function expectBadRequest(response: Response, code: string, message: string): Promise<void> {
  expect(await response.json()).toEqual({ error: { code, message } });
  expect(response.status).toBe(400);
}

async function expectOk(response: Response, id: string, status: string): Promise<void> {
  expect(await response.json()).toEqual({ id, status });
  expect(response.status).toBe(200);
}

beforeEach(() => {
  dataDirectory = createTempDirectory();
  vi.stubEnv("PROOFBOARD_DATA_DIR", dataDirectory);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(FIRST_TIME));
});

afterEach(() => {
  closeDatabase();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  removeTempDirectory(dataDirectory);
});

describe("POST /api/runs/[id]/decision: saving", () => {
  it("changes exactly the three decision columns of that run", async () => {
    const id = await submitRun({ testdiff: { findings: [], allowed: [] } });
    await submitRun();
    const before = snapshot();

    await expectOk(await decide(id, { status: "approved", note: "Looks good" }), id, "approved");

    const after = snapshot();
    expect(after.checks).toEqual(before.checks);
    expect(after.artifacts).toEqual(before.artifacts);
    expect(after.runs).toEqual(
      (before.runs as Record<string, unknown>[]).map((row) =>
        row.id === id
          ? { ...row, status: "approved", decision_note: "Looks good", decided_at: FIRST_TIME }
          : row,
      ),
    );
  });

  it("replaces the first decision, and clears its note when the new one has none", async () => {
    const id = await submitRun();
    await expectOk(
      await decide(id, { status: "needs-fix", note: "Fix the test" }),
      id,
      "needs-fix",
    );
    expect(decisionOf(id)).toEqual({
      status: "needs-fix",
      decision_note: "Fix the test",
      decided_at: FIRST_TIME,
    });
    vi.setSystemTime(new Date(SECOND_TIME));

    await expectOk(await decide(id, { status: "approved" }), id, "approved");

    expect(decisionOf(id)).toEqual({
      status: "approved",
      decision_note: null,
      decided_at: SECOND_TIME,
    });
  });

  it("stores a blank note as no note and any other note exactly as sent", async () => {
    const blank = await submitRun();
    const spaced = await submitRun();
    const note = "  first line\n\tsecond line \n";

    await expectOk(await decide(blank, { status: "approved", note: " \n " }), blank, "approved");
    await expectOk(await decide(spaced, { status: "needs-fix", note }), spaced, "needs-fix");

    expect(decisionOf(blank)?.decision_note).toBeNull();
    expect(decisionOf(spaced)?.decision_note).toBe(note);
  });

  it("stores a lone surrogate escape in the note as U+FFFD", async () => {
    const id = await submitRun();
    const body = String.raw`{"status":"needs-fix","note":"a\ud800b"}`;

    await expectOk(await decide(id, body), id, "needs-fix");

    expect(decisionOf(id)?.decision_note).toBe("a\uFFFDb");
  });

  it("decides a superseded run", async () => {
    const older = await submitRun({ branch: "feat/same" });
    await submitRun({ branch: "feat/same" });

    await expectOk(await decide(older, { status: "approved" }), older, "approved");

    expect(decisionOf(older)?.status).toBe("approved");
  });
});

describe("POST /api/runs/[id]/decision: the note rule", () => {
  async function unreadableRun(): Promise<string> {
    const id = await submitRun();
    getDatabase().prepare("UPDATE runs SET testdiff = 'not json' WHERE id = ?").run(id);
    return id;
  }

  it.each([
    ["a failed check", () => submitRun({ checks: ["passed", "failed"] })],
    ["a finding", () => submitRun({ testdiff: { findings: [{ kind: "x" }], allowed: [] } })],
    ["an unreadable report", unreadableRun],
  ])(
    "rejects an approval without a note for %s, then accepts one with a note",
    async (_case, create) => {
      const id = await create();
      const before = snapshot();

      await expectBadRequest(
        await decide(id, { status: "approved" }),
        "invalid_decision",
        NOTE_REQUIRED,
      );
      expect(snapshot()).toEqual(before);

      await expectOk(await decide(id, { status: "approved", note: "Accepted" }), id, "approved");
      expect(decisionOf(id)?.decision_note).toBe("Accepted");
    },
  );

  it.each([
    ["a skipped check", () => submitRun({ checks: ["passed", "skipped"] })],
    ["allowed entries", () => submitRun({ testdiff: { findings: [], allowed: [{ kind: "x" }] } })],
    [
      "a failed check of another run",
      async () => {
        await submitRun({ checks: ["failed"] });
        return submitRun();
      },
    ],
  ])("accepts an approval without a note despite %s", async (_case, create) => {
    const id = await create();

    await expectOk(await decide(id, { status: "approved" }), id, "approved");
  });

  it.each([
    ["without a note", { status: "needs-fix" }],
    ["with only whitespace", { status: "needs-fix", note: " \t\n" }],
  ])("rejects needs-fix %s and keeps the earlier decision", async (_case, body) => {
    const id = await submitRun();
    await expectOk(await decide(id, { status: "approved", note: "First" }), id, "approved");
    vi.setSystemTime(new Date(SECOND_TIME));
    const before = snapshot();

    await expectBadRequest(await decide(id, body), "invalid_decision", NOTE_REQUIRED);

    expect(snapshot()).toEqual(before);
    expect(decisionOf(id)).toEqual({
      status: "approved",
      decision_note: "First",
      decided_at: FIRST_TIME,
    });
  });
});

describe("POST /api/runs/[id]/decision: the request", () => {
  it.each([
    "text/plain",
    "application/x-www-form-urlencoded",
    "multipart/form-data",
    "application/json-patch+json",
    null,
  ])("rejects the media type %j and changes nothing", async (contentType) => {
    const id = await submitRun();
    const before = snapshot();

    await expectBadRequest(
      await decide(id, { status: "approved" }, contentType),
      "invalid_request",
      "Send the request as application/json.",
    );
    expect(snapshot()).toEqual(before);
  });

  it("accepts the media type in another case and with a charset", async () => {
    const id = await submitRun();

    await expectOk(
      await decide(id, { status: "approved" }, "Application/JSON; charset=utf-8"),
      id,
      "approved",
    );
  });

  it.each(["", "{", '{"status": "approved",}'])("answers invalid_json for %j", async (body) => {
    const id = await submitRun();

    await expectBadRequest(await decide(id, body), "invalid_json", "The body must be valid JSON.");
  });

  it("answers invalid_decision with the message of the input check", async () => {
    const id = await submitRun();

    await expectBadRequest(
      await decide(id, { status: "pending" }),
      "invalid_decision",
      'status: must be "approved" or "needs-fix"',
    );
  });
});

describe("POST /api/runs/[id]/decision: not_found", () => {
  it.each([
    ["an unknown id", () => UNKNOWN_ID],
    ["an empty id", () => ""],
    ["a real id in uppercase", (id: string) => id.toUpperCase()],
  ])("answers 404 for %s and changes nothing", async (_case, change) => {
    const id = await submitRun();
    const before = snapshot();

    const response = await decide(change(id), { status: "approved", note: "ok" });

    expect(await response.text()).toBe(NOT_FOUND);
    expect(response.status).toBe(404);
    expect(snapshot()).toEqual(before);
  });

  it("checks the body before the run, and the run before the note rule", async () => {
    await submitRun();

    await expectBadRequest(
      await decide(UNKNOWN_ID, { status: "pending" }),
      "invalid_decision",
      'status: must be "approved" or "needs-fix"',
    );
    const response = await decide(UNKNOWN_ID, { status: "needs-fix" });
    expect(await response.text()).toBe(NOT_FOUND);
    expect(response.status).toBe(404);
  });
});

describe("POST /api/runs/[id]/decision: internal", () => {
  it("answers 500 for a missing data directory, logs it and does not create it", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const missing = path.join(dataDirectory, "missing");
    vi.stubEnv("PROOFBOARD_DATA_DIR", missing);

    const response = await decide(UNKNOWN_ID, { status: "approved" });

    expect(await response.text()).toBe(INTERNAL);
    expect(response.status).toBe(500);
    expect(logError).toHaveBeenCalledOnce();
    expect(String(logError.mock.calls[0]?.[1])).toContain(missing);
    expect(pathExists(missing)).toBe(false);
  });
});

describe("route module", () => {
  it("exports only POST", () => {
    expect(Object.keys(routeModule)).toEqual(["POST"]);
  });
});
