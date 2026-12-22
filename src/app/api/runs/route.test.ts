import { createHash } from "node:crypto";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase } from "@/db/connection";
import { SCHEMA_VERSION } from "@/db/schema";
import {
  createTempDirectory,
  listTree,
  pathExists,
  readTestFile,
  removeTempDirectory,
  writeTestFile,
} from "@/testing/temp-dir";
import * as routeModule from "./route";

const { POST } = routeModule;

const URL = "http://127.0.0.1:3000/api/runs";
const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UNKNOWN_PART =
  'Send one "run" part and at most 20 "screenshot" parts; no other part is accepted.';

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

function rows(table: "runs" | "checks" | "artifacts"): unknown[] {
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

describe("POST /api/runs: text that is not valid UTF-8", () => {
  it("stores an invalid byte and a lone surrogate escape as U+FFFD", async () => {
    const run = {
      ...validRun(),
      title: "a<SURROGATE>b",
      checks: [{ name: "test", status: "passed", command: "npm test", outputTail: "x<BYTE>y" }],
    };
    // The escape is written into the JSON text itself, and the byte goes in
    // after encoding, so neither is repaired before the handler reads the part.
    const json = JSON.stringify(run).replace("<SURROGATE>", String.raw`\ud800`);
    const [beforeByte = "", afterByte = ""] = json.split("<BYTE>");
    const encoder = new TextEncoder();
    const file = new File(
      [encoder.encode(beforeByte), new Uint8Array([0xff]), encoder.encode(afterByte)],
      "run.json",
      { type: "application/json" },
    );

    const response = await POST(multipartRequest([["run", file]]));

    expect(response.status).toBe(201);
    expect(rows("runs")).toEqual([expect.objectContaining({ title: "a\uFFFDb" })]);
    expect(rows("checks")).toEqual([expect.objectContaining({ output_tail: "x\uFFFDy" })]);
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

  it.each([["note", "text"]])("rejects an extra %s part", async (name, value) => {
    await expectRejected(
      multipartRequest([
        ["run", JSON.stringify(validRun())],
        [name, value],
      ]),
      "invalid_request",
      UNKNOWN_PART,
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

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];

function image(signature: readonly number[], name: string, type = "", extra = 0): File {
  const bytes = new Uint8Array(signature.length + extra);
  bytes.set(signature);
  bytes.fill(0x5a, signature.length);
  return new File([bytes], name, { type });
}

function screenshotRequest(...screenshots: readonly (string | File)[]): Request {
  return multipartRequest([
    ["run", JSON.stringify(validRun())],
    ...screenshots.map((screenshot) => ["screenshot", screenshot] as const),
  ]);
}

async function bytesOf(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The run directories below `artifacts`, if that directory exists. */
function runDirectories(): string[] {
  const artifacts = path.join(dataDirectory, "artifacts");
  return pathExists(artifacts) ? listTree(artifacts) : [];
}

async function expectScreenshotRejected(
  request: Request,
  code: string,
  message: string,
): Promise<void> {
  await expectRejected(request, code, message);
  expect(rows("artifacts")).toEqual([]);
  expect(listTree(dataDirectory)).not.toContain("artifacts");
}

describe("POST /api/runs: screenshots", () => {
  it("stores the rows in order and the same bytes on disk", async () => {
    const png = image(PNG, "first.png", "image/png", 100);
    const jpeg = image(JPEG, " second shot.jpeg ", "image/jpeg", 7);

    const response = await POST(screenshotRequest(png, jpeg));
    const { id } = (await response.json()) as { id: string };

    expect(response.status).toBe(201);
    const artifacts = rows("artifacts") as { id: string }[];
    expect(artifacts).toEqual([
      {
        id: expect.stringMatching(UUID),
        run_id: id,
        position: 0,
        original_name: "first.png",
        mime_type: "image/png",
        size_bytes: 108,
        sha256: sha256(await bytesOf(png)),
      },
      {
        id: expect.stringMatching(UUID),
        run_id: id,
        position: 1,
        original_name: " second shot.jpeg ",
        mime_type: "image/jpeg",
        size_bytes: 11,
        sha256: sha256(await bytesOf(jpeg)),
      },
    ]);
    const [first, second] = artifacts.map((artifact) => artifact.id);
    expect(listTree(path.join(dataDirectory, "artifacts"))).toEqual(
      [id, path.join(id, `${first}.png`), path.join(id, `${second}.jpg`)].toSorted(),
    );
    const runDirectory = path.join(dataDirectory, "artifacts", id);
    expect(new Uint8Array(readTestFile(path.join(runDirectory, `${first}.png`)))).toEqual(
      await bytesOf(png),
    );
    expect(new Uint8Array(readTestFile(path.join(runDirectory, `${second}.jpg`)))).toEqual(
      await bytesOf(jpeg),
    );
  });

  it("takes the type from the content when the Content-Type and the name disagree", async () => {
    const response = await POST(screenshotRequest(image(WEBP, "shot.png", "image/png")));
    const { id } = (await response.json()) as { id: string };

    expect(response.status).toBe(201);
    const [artifact] = rows("artifacts") as { id: string; mime_type: string }[];
    expect(artifact?.mime_type).toBe("image/webp");
    expect(runDirectories()).toEqual([id, path.join(id, `${artifact?.id}.webp`)]);
  });

  it("does not create the artifacts directory for a run without screenshots", async () => {
    const response = await POST(runRequest(validRun()));

    expect(response.status).toBe(201);
    expect(rows("artifacts")).toEqual([]);
    expect(listTree(dataDirectory)).not.toContain("artifacts");
  });

  it("accepts 20 screenshots", async () => {
    const screenshots = Array.from({ length: 20 }, (_, index) => image(PNG, `${index}.png`));

    const response = await POST(screenshotRequest(...screenshots));

    expect(response.status).toBe(201);
    expect(rows("artifacts")).toHaveLength(20);
  });
});

describe("POST /api/runs: invalid_screenshot", () => {
  it("rejects HTML named .png and sent as image/png", async () => {
    const html = new File(["<!doctype html><html></html>"], "x.png", { type: "image/png" });

    await expectScreenshotRejected(
      screenshotRequest(image(PNG, "ok.png"), html),
      "invalid_screenshot",
      "screenshot[1]: must be a PNG, JPEG or WebP image",
    );
  });

  it("rejects an empty file", async () => {
    await expectScreenshotRejected(
      screenshotRequest(new File([], "empty.png", { type: "image/png" })),
      "invalid_screenshot",
      "screenshot[0]: must be a PNG, JPEG or WebP image",
    );
  });

  it("rejects a screenshot sent as text", async () => {
    await expectScreenshotRejected(
      screenshotRequest(image(PNG, "ok.png"), "not a file"),
      "invalid_screenshot",
      "screenshot[1]: must be a file, not a text field",
    );
  });

  it("rejects 21 screenshots", async () => {
    const screenshots = Array.from({ length: 21 }, (_, index) => image(PNG, `${index}.png`));

    await expectScreenshotRejected(
      screenshotRequest(...screenshots),
      "invalid_screenshot",
      "screenshot: send at most 20 files, got 21",
    );
  });

  it("rejects a screenshot of 10485761 bytes", async () => {
    await expectScreenshotRejected(
      screenshotRequest(image(PNG, "big.png", "image/png", 10485761 - PNG.length)),
      "invalid_screenshot",
      "screenshot[0]: must be at most 10485760 bytes, got 10485761",
    );
  });

  it.each([
    ["blank", " ", "screenshot[0]: the file name must not be blank"],
    [
      "256 characters long",
      `${"n".repeat(252)}.png`,
      "screenshot[0]: the file name must be at most 255 characters, got 256",
    ],
  ])("rejects a file name that is %s", async (_case, name, message) => {
    await expectScreenshotRejected(
      screenshotRequest(image(PNG, name)),
      "invalid_screenshot",
      message,
    );
  });

  it("checks the run before the screenshots", async () => {
    const html = new File(["<html>"], "x.png", { type: "image/png" });

    await expectScreenshotRejected(
      multipartRequest([
        ["run", JSON.stringify({ ...validRun(), title: "" })],
        ["screenshot", html],
      ]),
      "invalid_run",
      "title: must not be blank",
    );
  });

  it("rejects an unknown part next to a valid screenshot", async () => {
    await expectScreenshotRejected(
      multipartRequest([
        ["run", JSON.stringify(validRun())],
        ["screenshot", image(PNG, "ok.png")],
        ["screenshots", image(PNG, "ok.png")],
      ]),
      "invalid_request",
      UNKNOWN_PART,
    );
  });
});

describe("POST /api/runs: screenshot rollback (R9)", () => {
  async function expectInternalError(request: Request): Promise<void> {
    const response = await POST(request);

    expect(await response.text()).toBe('{"error":{"code":"internal"}}');
    expect(response.status).toBe(500);
    expect(rows("runs")).toEqual([]);
    expect(rows("checks")).toEqual([]);
    expect(rows("artifacts")).toEqual([]);
  }

  it("removes the run directory when the second artifact row fails", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    getDatabase().exec(
      `CREATE TRIGGER fail_second_artifact BEFORE INSERT ON artifacts WHEN NEW.position = 1
       BEGIN SELECT RAISE(ABORT, 'forced failure in /secret/path'); END`,
    );

    await expectInternalError(screenshotRequest(image(PNG, "a.png"), image(JPEG, "b.jpg")));

    expect(runDirectories()).toEqual([]);
    expect(logError).toHaveBeenCalledOnce();
    expect(String(logError.mock.calls[0]?.[1])).toContain("forced failure");
  });

  it("answers 500 when artifacts is a regular file and leaves it as it was", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const artifacts = path.join(dataDirectory, "artifacts");
    writeTestFile(artifacts, "not a directory");

    await expectInternalError(screenshotRequest(image(PNG, "a.png")));

    expect(readTestFile(artifacts).toString()).toBe("not a directory");
    expect(listTree(dataDirectory).filter((entry) => entry.startsWith("artifacts"))).toEqual([
      "artifacts",
    ]);
  });

  it("answers 500 for a data directory that does not exist and does not create it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const missing = path.join(dataDirectory, "missing");
    vi.stubEnv("PROOFBOARD_DATA_DIR", missing);

    const response = await POST(screenshotRequest(image(PNG, "a.png")));

    expect(await response.text()).toBe('{"error":{"code":"internal"}}');
    expect(response.status).toBe(500);
    expect(pathExists(missing)).toBe(false);
  });

  it("opens the database before it writes any file", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    getDatabase().pragma(`user_version = ${SCHEMA_VERSION + 1}`);
    closeDatabase();

    const response = await POST(screenshotRequest(image(PNG, "a.png")));

    expect(await response.text()).toBe('{"error":{"code":"internal"}}');
    expect(response.status).toBe(500);
    expect(listTree(dataDirectory)).not.toContain("artifacts");
  });
});

describe("route module", () => {
  it("exports only POST", () => {
    expect(Object.keys(routeModule)).toEqual(["POST"]);
  });
});
