import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/runs/route";
import { closeDatabase, getDatabase } from "@/db/connection";
import {
  createTempDirectory,
  pathExists,
  removeTempDirectory,
  removeTestFile,
  writeTestFile,
} from "@/testing/temp-dir";
import * as routeModule from "./route";

const { GET } = routeModule;

const RUNS_URL = "http://127.0.0.1:3000/api/runs";
const UNKNOWN_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const NOT_FOUND = '{"error":{"code":"not_found"}}';
const INTERNAL = '{"error":{"code":"internal"}}';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];

interface StoredFile {
  readonly id: string;
  readonly runId: string;
  readonly filePath: string;
}

let dataDirectory: string;

/** The signature, then every byte value, so a changed or dropped byte shows. */
function imageBytes(signature: readonly number[], marker: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([
    ...signature,
    marker,
    ...Array.from({ length: 256 }, (_, index) => index),
  ]);
}

/** Submits one run through the real ingest and returns its artifacts in order. */
async function submitImages(...images: readonly File[]): Promise<StoredFile[]> {
  const run = {
    repo: "proofboard",
    branch: "feat/artifacts",
    commitSha: "0123456789abcdef0123456789abcdef01234567",
    title: "Serve artifacts",
    checks: [{ name: "test", status: "passed", command: "npm test" }],
  };
  const formData = new FormData();
  formData.append("run", JSON.stringify(run));
  for (const image of images) {
    formData.append("screenshot", image);
  }
  const response = await POST(new Request(RUNS_URL, { method: "POST", body: formData }));
  expect(response.status).toBe(201);
  const { id: runId } = (await response.json()) as { id: string };
  const rows = getDatabase()
    .prepare<[string], { id: string; mimeType: string }>(
      "SELECT id, mime_type AS mimeType FROM artifacts WHERE run_id = ? ORDER BY position",
    )
    .all(runId);
  const extensions: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
  };
  return rows.map((row) => ({
    id: row.id,
    runId,
    filePath: path.join(dataDirectory, "artifacts", runId, `${row.id}.${extensions[row.mimeType]}`),
  }));
}

async function submitImage(
  bytes: Uint8Array<ArrayBuffer>,
  name = "shot.png",
  type = "",
): Promise<StoredFile> {
  const [stored] = await submitImages(new File([bytes], name, { type }));
  if (stored === undefined) {
    throw new Error("The run has no artifact.");
  }
  return stored;
}

function get(id: string): Promise<Response> {
  return GET(new Request(`http://127.0.0.1:3000/api/artifacts/${encodeURIComponent(id)}`), {
    params: Promise.resolve({ id }),
  });
}

async function bodyBytes(response: Response): Promise<Uint8Array> {
  return new Uint8Array(await response.arrayBuffer());
}

async function expectInternalError(id: string): Promise<void> {
  const response = await get(id);

  expect(await response.text()).toBe(INTERNAL);
  expect(response.status).toBe(500);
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

describe("GET /api/artifacts/[id]: found", () => {
  it.each([
    ["image/png", PNG],
    ["image/jpeg", JPEG],
    ["image/webp", WEBP],
  ])("answers 200 with the bytes and the headers of a %s", async (type, signature) => {
    const bytes = imageBytes(signature, 1);
    const stored = await submitImage(bytes);

    const response = await get(stored.id);

    expect(response.status).toBe(200);
    expect(await bodyBytes(response)).toEqual(bytes);
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": type,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      "cache-control": "private, no-store",
    });
  });

  it("serves a file with a wrong declared type as the detected type", async () => {
    const bytes = imageBytes(WEBP, 2);
    const stored = await submitImage(bytes, "shot.png", "image/png");

    const response = await get(stored.id);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(await bodyBytes(response)).toEqual(bytes);
  });

  it("answers each image of a run and of another run with its own bytes", async () => {
    const first = imageBytes(PNG, 3);
    const second = imageBytes(JPEG, 4);
    const other = imageBytes(PNG, 5);
    const [firstStored, secondStored] = await submitImages(
      new File([first], "first.png"),
      new File([second], "second.jpg"),
    );
    const otherStored = await submitImage(other);

    expect(otherStored.runId).not.toBe(firstStored?.runId);
    expect(await bodyBytes(await get(firstStored?.id ?? ""))).toEqual(first);
    expect(await bodyBytes(await get(secondStored?.id ?? ""))).toEqual(second);
    expect(await bodyBytes(await get(otherStored.id))).toEqual(other);
  });
});

describe("GET /api/artifacts/[id]: not_found", () => {
  it.each([UNKNOWN_ID, "..", "../../proofboard.db", ""])("answers 404 for %j", async (id) => {
    await submitImage(imageBytes(PNG, 6));

    const response = await get(id);

    expect(await response.text()).toBe(NOT_FOUND);
    expect(response.status).toBe(404);
  });

  it.each([
    ["with an extension", (id: string) => `${id}.png`],
    ["in uppercase", (id: string) => id.toUpperCase()],
  ])("answers 404 for a real id %s", async (_case, change) => {
    const stored = await submitImage(imageBytes(PNG, 7));

    const response = await get(change(stored.id));

    expect(await response.text()).toBe(NOT_FOUND);
    expect(response.status).toBe(404);
  });
});

describe("GET /api/artifacts/[id]: internal", () => {
  it("answers 500 when the file is missing", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const stored = await submitImage(imageBytes(PNG, 8));
    removeTestFile(stored.filePath);

    await expectInternalError(stored.id);

    expect(logError).toHaveBeenCalledOnce();
    expect(String(logError.mock.calls[0]?.[1])).toContain("ENOENT");
  });

  it("answers 500 when the file is shorter than the stored size", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bytes = imageBytes(PNG, 9);
    const stored = await submitImage(bytes);
    writeTestFile(stored.filePath, bytes.subarray(0, bytes.length - 1));

    await expectInternalError(stored.id);

    expect(logError).toHaveBeenCalledOnce();
    expect(String(logError.mock.calls[0]?.[1])).toContain(
      `${bytes.length - 1} bytes on disk, but ${bytes.length} are stored`,
    );
  });

  it("answers 500 when the file is longer than the stored size", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bytes = imageBytes(PNG, 11);
    const stored = await submitImage(bytes);
    writeTestFile(stored.filePath, Uint8Array.from([...bytes, 0]));

    await expectInternalError(stored.id);

    expect(logError).toHaveBeenCalledOnce();
    expect(String(logError.mock.calls[0]?.[1])).toContain(
      `${bytes.length + 1} bytes on disk, but ${bytes.length} are stored`,
    );
  });

  it("answers 500 when one byte of the file changed and its size did not", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bytes = imageBytes(PNG, 12);
    const stored = await submitImage(bytes);
    const lastIndex = bytes.length - 1;
    const changed = Uint8Array.from(bytes, (value, index) =>
      index === lastIndex ? value ^ 0xff : value,
    );
    writeTestFile(stored.filePath, changed);

    await expectInternalError(stored.id);

    expect(logError).toHaveBeenCalledOnce();
    expect(String(logError.mock.calls[0]?.[1])).toContain(
      `Artifact ${stored.id} does not match its stored SHA-256.`,
    );
  });

  it("answers 500 for an unknown mime_type and logs the type, not a missing file", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const stored = await submitImage(imageBytes(PNG, 10));
    getDatabase()
      .prepare("UPDATE artifacts SET mime_type = 'text/html' WHERE id = ?")
      .run(stored.id);

    await expectInternalError(stored.id);

    expect(logError).toHaveBeenCalledOnce();
    const reason = String(logError.mock.calls[0]?.[1]);
    expect(reason).toContain("unknown mime_type text/html");
    expect(reason).not.toContain("ENOENT");
  });

  it("answers 500 for a missing data directory and does not create it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const missing = path.join(dataDirectory, "missing");
    vi.stubEnv("PROOFBOARD_DATA_DIR", missing);

    await expectInternalError(UNKNOWN_ID);

    expect(pathExists(missing)).toBe(false);
  });
});

describe("route module", () => {
  it("exports only GET", () => {
    expect(Object.keys(routeModule)).toEqual(["GET"]);
  });
});
