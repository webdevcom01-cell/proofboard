import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase } from "@/db/connection";
import { createTempDirectory, removeTempDirectory } from "@/testing/temp-dir";
import * as routeModule from "./route";

const { POST } = routeModule;

const URL = "http://127.0.0.1:3000/api/runs";
const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

let dataDirectory: string;

function validRun(): Record<string, unknown> {
  return {
    repo: "proofboard",
    branch: "feat/ingest",
    commitSha: COMMIT_SHA.toUpperCase(),
    title: "Add ingest",
    prUrl: "https://example.com/pull/3",
    checks: [
      { name: "test", status: "passed", command: "npm test", durationMs: 1200, outputTail: "ok" },
      { name: "lint", status: "failed", command: "npm run lint" },
    ],
  };
}

function validReport(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    head: { commit: COMMIT_SHA.toUpperCase() },
    findings: [{ kind: "literal-changed", path: "a.test.ts", line: 3 }],
    allowed: [],
    future: "kept",
  };
}

function multipartRequest(parts: readonly (readonly [string, string | Blob])[]): Request {
  const formData = new FormData();
  for (const [name, value] of parts) {
    formData.append(name, value);
  }
  return new Request(URL, { method: "POST", body: formData });
}

function runRequest(run: unknown): Request {
  return multipartRequest([["run", JSON.stringify(run)]]);
}

function rows(table: "runs" | "checks"): unknown[] {
  return getDatabase().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
}

async function expectRejected(request: Request, code: string, message: string): Promise<void> {
  const response = await POST(request);

  expect(await response.json()).toEqual({ error: { code, message } });
  expect(response.status).toBe(400);
  expect(rows("runs")).toEqual([]);
  expect(rows("checks")).toEqual([]);
}

beforeEach(() => {
  dataDirectory = createTempDirectory();
  vi.stubEnv("PROOFBOARD_DATA_DIR", dataDirectory);
});

afterEach(() => {
  closeDatabase();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  removeTempDirectory(dataDirectory);
});

describe("POST /api/runs: created", () => {
  it("answers 201 with the id and url and stores the run and its checks", async () => {
    const before = new Date().toISOString();
    const response = await POST(runRequest(validRun()));
    const after = new Date().toISOString();
    const body: unknown = await response.json();

    expect(response.status).toBe(201);
    expect(body).toEqual({ id: expect.stringMatching(UUID), url: expect.any(String) });
    const { id, url } = body as { id: string; url: string };
    expect(url).toBe(`/runs/${id}`);

    const [run, ...otherRuns] = rows("runs") as { created_at: string }[];
    expect(otherRuns).toEqual([]);
    expect(run).toEqual({
      id,
      repo: "proofboard",
      branch: "feat/ingest",
      commit_sha: COMMIT_SHA,
      title: "Add ingest",
      pr_url: "https://example.com/pull/3",
      testdiff: null,
      status: "pending",
      decision_note: null,
      decided_at: null,
      created_at: expect.stringMatching(ISO_UTC),
    });
    const createdAt = run?.created_at ?? "";
    expect(createdAt >= before && createdAt <= after).toBe(true);

    const checks = rows("checks") as { id: string }[];
    expect(checks).toEqual([
      {
        id: expect.stringMatching(UUID),
        run_id: id,
        position: 0,
        name: "test",
        status: "passed",
        command: "npm test",
        duration_ms: 1200,
        output_tail: "ok",
      },
      {
        id: expect.stringMatching(UUID),
        run_id: id,
        position: 1,
        name: "lint",
        status: "failed",
        command: "npm run lint",
        duration_ms: null,
        output_tail: null,
      },
    ]);
    expect(new Set([id, ...checks.map((check) => check.id)]).size).toBe(3);
  });

  it("answers 201 for a run with a testdiff report and stores it as compact JSON", async () => {
    const response = await POST(runRequest({ ...validRun(), testdiff: validReport() }));

    expect(response.status).toBe(201);
    expect(rows("runs")).toEqual([
      expect.objectContaining({ testdiff: JSON.stringify(validReport()) }),
    ]);
  });

  it("accepts the run part sent as a file", async () => {
    const file = new File([JSON.stringify(validRun())], "run.json", { type: "application/json" });

    const response = await POST(multipartRequest([["run", file]]));

    expect(response.status).toBe(201);
    expect(rows("runs")).toHaveLength(1);
  });

  it("creates a new run for a repeated submission (R1)", async () => {
    const first = (await (await POST(runRequest(validRun()))).json()) as { id: string };
    const second = (await (await POST(runRequest(validRun()))).json()) as { id: string };

    expect(first.id).not.toBe(second.id);
    expect(rows("runs")).toHaveLength(2);
    expect(rows("checks")).toHaveLength(4);
  });
});

describe("POST /api/runs: invalid_request", () => {
  const notMultipart = "Send the request as multipart/form-data.";

  it("rejects a JSON body", async () => {
    const request = new Request(URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validRun()),
    });

    await expectRejected(request, "invalid_request", notMultipart);
  });

  it("rejects a URL-encoded body that carries a valid run", async () => {
    const request = new Request(URL, {
      method: "POST",
      body: new URLSearchParams({ run: JSON.stringify(validRun()) }),
    });

    // Without the content type check, `formData()` would parse this body.
    expect(request.headers.get("content-type")).toContain("application/x-www-form-urlencoded");
    await expectRejected(request, "invalid_request", notMultipart);
  });

  it("rejects a request without a content type", async () => {
    const request = new Request(URL, { method: "POST" });

    await expectRejected(request, "invalid_request", notMultipart);
  });

  it.each([
    ["a body that is not multipart", "multipart/form-data; boundary=x", "not multipart"],
    ["a missing boundary", "multipart/form-data", "--x\r\n\r\n--x--\r\n"],
    [
      "a body cut before the closing boundary",
      "multipart/form-data; boundary=x",
      '--x\r\ncontent-disposition: form-data; name="run"\r\n\r\n{"repo":',
    ],
  ])("rejects %s", async (_case, contentType, body) => {
    const request = new Request(URL, {
      method: "POST",
      headers: { "content-type": contentType },
      body,
    });

    await expectRejected(request, "invalid_request", "The body is not valid multipart/form-data.");
  });

  it("rejects a request without the run part", async () => {
    await expectRejected(multipartRequest([]), "invalid_request", 'Send exactly one "run" part.');
  });

  it("rejects a repeated run part", async () => {
    const run = JSON.stringify(validRun());

    await expectRejected(
      multipartRequest([
        ["run", run],
        ["run", run],
      ]),
      "invalid_request",
      'Send exactly one "run" part.',
    );
  });

  it.each([
    ["screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png")],
    ["note", "text"],
  ])("rejects an extra %s part", async (name, value) => {
    await expectRejected(
      multipartRequest([
        ["run", JSON.stringify(validRun())],
        [name, value],
      ]),
      "invalid_request",
      'Send only the "run" part; no other part is accepted.',
    );
  });
});

describe("POST /api/runs: invalid_json", () => {
  it.each(["", "{", "not json", '{"repo": "proofboard",}'])(
    "rejects the run part %j",
    async (text) => {
      await expectRejected(
        multipartRequest([["run", text]]),
        "invalid_json",
        'The "run" part must be valid JSON.',
      );
    },
  );
});

describe("POST /api/runs: invalid_run", () => {
  it("rejects JSON that is not an object", async () => {
    await expectRejected(runRequest([validRun()]), "invalid_run", "run: must be a JSON object");
  });

  it("rejects a run that breaks a run rule", async () => {
    await expectRejected(
      runRequest({ ...validRun(), commitSha: "abc123" }),
      "invalid_run",
      "commitSha: must be the full commit SHA, 40 hexadecimal characters",
    );
  });

  it("rejects a run whose second check breaks a check rule", async () => {
    const checks = [
      { name: "test", status: "passed", command: "npm test" },
      { name: "lint", status: "broken", command: "npm run lint" },
    ];

    await expectRejected(
      runRequest({ ...validRun(), checks }),
      "invalid_run",
      'checks[1].status: must be "passed", "failed" or "skipped"',
    );
  });

  it.each([
    [
      "for another commit",
      { ...validReport(), head: { commit: OTHER_SHA } },
      `testdiff.head.commit: must equal commitSha ${COMMIT_SHA}, got ${OTHER_SHA}`,
    ],
    [
      "without allowed",
      { schemaVersion: 1, head: { commit: COMMIT_SHA }, findings: [] },
      "testdiff.allowed: must be an array",
    ],
    [
      "with schemaVersion 2",
      { ...validReport(), schemaVersion: 2 },
      "testdiff.schemaVersion: must be the number 1",
    ],
  ])("rejects a testdiff report %s", async (_case, testdiff, message) => {
    await expectRejected(runRequest({ ...validRun(), testdiff }), "invalid_run", message);
  });
});

describe("POST /api/runs: internal error", () => {
  it("rolls back the run and the first check when the second check fails (R9)", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // ABORT undoes only the failing statement. ROLLBACK would undo the whole
    // transaction by itself and hide a missing transaction in insertRun.
    getDatabase().exec(
      `CREATE TRIGGER fail_second_check BEFORE INSERT ON checks WHEN NEW.position = 1
       BEGIN SELECT RAISE(ABORT, 'forced failure in /secret/path'); END`,
    );

    const response = await POST(runRequest(validRun()));

    expect(await response.text()).toBe('{"error":{"code":"internal"}}');
    expect(response.status).toBe(500);
    expect(rows("runs")).toEqual([]);
    expect(rows("checks")).toEqual([]);
    expect(logError).toHaveBeenCalledOnce();
    expect(String(logError.mock.calls[0]?.[1])).toContain("forced failure");
  });

  it("answers 500 without details when the data directory is not configured", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("PROOFBOARD_DATA_DIR", undefined);

    const response = await POST(runRequest(validRun()));

    expect(await response.text()).toBe('{"error":{"code":"internal"}}');
    expect(response.status).toBe(500);
    expect(logError).toHaveBeenCalledOnce();
  });
});

describe("route module", () => {
  it("exports only POST", () => {
    expect(Object.keys(routeModule)).toEqual(["POST"]);
  });
});
