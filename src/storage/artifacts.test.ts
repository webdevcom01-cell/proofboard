import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTempDirectory,
  listTree,
  makeDirectory,
  pathExists,
  readTestFile,
  removeTempDirectory,
} from "@/testing/temp-dir";
import {
  type ArtifactFile,
  getDataDirectory,
  readArtifactFile,
  removeRunArtifacts,
  writeRunArtifacts,
} from "./artifacts";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_RUN_ID = "22222222-2222-4222-8222-222222222222";
const PNG_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JPEG_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const WEBP_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const UNSAFE_IDS = [
  "",
  ".",
  "..",
  "../..",
  "not-a-uuid",
  "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
  `${RUN_ID}/..`,
];

// The data directory sits one level below the temporary root, so even a path
// that escapes it by ".." stays inside the root that the test removes.
let root: string;
let dataDirectory: string;

function artifact(id: string, mimeType: ArtifactFile["mimeType"], content: string): ArtifactFile {
  return { id, mimeType, bytes: new TextEncoder().encode(content) };
}

function sampleArtifacts(): ArtifactFile[] {
  return [
    artifact(PNG_ID, "image/png", "png bytes"),
    artifact(JPEG_ID, "image/jpeg", "jpeg bytes"),
    artifact(WEBP_ID, "image/webp", "webp bytes"),
  ];
}

function runFile(runId: string, fileName: string): string {
  return path.join(dataDirectory, "artifacts", runId, fileName);
}

beforeEach(() => {
  root = createTempDirectory();
  dataDirectory = path.join(root, "data");
  makeDirectory(dataDirectory);
});

afterEach(() => {
  vi.unstubAllEnvs();
  removeTempDirectory(root);
});

describe("writeRunArtifacts", () => {
  it("writes each image under its id with the extension of its type", () => {
    writeRunArtifacts(dataDirectory, RUN_ID, sampleArtifacts());

    expect(listTree(dataDirectory)).toEqual([
      "artifacts",
      path.join("artifacts", RUN_ID),
      path.join("artifacts", RUN_ID, `${PNG_ID}.png`),
      path.join("artifacts", RUN_ID, `${JPEG_ID}.jpg`),
      path.join("artifacts", RUN_ID, `${WEBP_ID}.webp`),
    ]);
    expect(readTestFile(runFile(RUN_ID, `${PNG_ID}.png`)).toString()).toBe("png bytes");
    expect(readTestFile(runFile(RUN_ID, `${JPEG_ID}.jpg`)).toString()).toBe("jpeg bytes");
    expect(readTestFile(runFile(RUN_ID, `${WEBP_ID}.webp`)).toString()).toBe("webp bytes");
  });

  it("keeps every byte value", () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);

    writeRunArtifacts(dataDirectory, RUN_ID, [{ id: PNG_ID, mimeType: "image/png", bytes }]);

    expect(new Uint8Array(readTestFile(runFile(RUN_ID, `${PNG_ID}.png`)))).toEqual(bytes);
  });

  it("uses an existing artifacts directory and keeps the runs in it", () => {
    writeRunArtifacts(dataDirectory, OTHER_RUN_ID, [artifact(PNG_ID, "image/png", "other")]);

    writeRunArtifacts(dataDirectory, RUN_ID, [artifact(PNG_ID, "image/png", "this")]);

    expect(readTestFile(runFile(OTHER_RUN_ID, `${PNG_ID}.png`)).toString()).toBe("other");
    expect(readTestFile(runFile(RUN_ID, `${PNG_ID}.png`)).toString()).toBe("this");
  });

  it("does not touch the file system without images", () => {
    const missing = path.join(root, "missing");

    writeRunArtifacts(missing, RUN_ID, []);
    writeRunArtifacts(dataDirectory, RUN_ID, []);

    expect(pathExists(missing)).toBe(false);
    expect(listTree(dataDirectory)).toEqual([]);
  });

  it("throws for a missing data directory and does not create it", () => {
    const missing = path.join(root, "missing");

    expect(() => writeRunArtifacts(missing, RUN_ID, sampleArtifacts())).toThrow("ENOENT");
    expect(pathExists(missing)).toBe(false);
  });

  it("names the artifacts directory, not the run directory, for a missing data directory", () => {
    const missing = path.join(root, "missing");

    // The closing quote matters: the run directory path starts with the same text.
    expect(() => writeRunArtifacts(missing, RUN_ID, sampleArtifacts())).toThrow(
      `mkdir '${path.join(missing, "artifacts")}'`,
    );
  });

  it("throws for a run id that already has a directory and leaves its files untouched", () => {
    writeRunArtifacts(dataDirectory, RUN_ID, [artifact(PNG_ID, "image/png", "first")]);
    const before = listTree(root);

    expect(() =>
      writeRunArtifacts(dataDirectory, RUN_ID, [artifact(JPEG_ID, "image/jpeg", "second")]),
    ).toThrow("EEXIST");
    expect(listTree(root)).toEqual(before);
    expect(readTestFile(runFile(RUN_ID, `${PNG_ID}.png`)).toString()).toBe("first");
  });

  it("removes the run directory when the second image fails", () => {
    const repeatedId = [artifact(PNG_ID, "image/png", "one"), artifact(PNG_ID, "image/png", "two")];

    expect(() => writeRunArtifacts(dataDirectory, RUN_ID, repeatedId)).toThrow("EEXIST");
    expect(listTree(dataDirectory)).toEqual(["artifacts"]);
  });

  it.each(UNSAFE_IDS)("throws for the run id %j and changes nothing", (runId) => {
    writeRunArtifacts(dataDirectory, OTHER_RUN_ID, sampleArtifacts());
    const before = listTree(root);

    expect(() => writeRunArtifacts(dataDirectory, runId, sampleArtifacts())).toThrow(
      `The run id must be a lowercase UUID, got ${JSON.stringify(runId)}.`,
    );
    expect(listTree(root)).toEqual(before);
  });

  it.each(UNSAFE_IDS)("throws for the artifact id %j and changes nothing", (artifactId) => {
    const before = listTree(root);
    const artifacts = [...sampleArtifacts(), artifact(artifactId, "image/png", "x")];

    expect(() => writeRunArtifacts(dataDirectory, RUN_ID, artifacts)).toThrow(
      `The artifact id must be a lowercase UUID, got ${JSON.stringify(artifactId)}.`,
    );
    expect(listTree(root)).toEqual(before);
  });
});

describe("removeRunArtifacts", () => {
  it("removes one run and keeps the files of another", () => {
    writeRunArtifacts(dataDirectory, RUN_ID, sampleArtifacts());
    writeRunArtifacts(dataDirectory, OTHER_RUN_ID, [artifact(PNG_ID, "image/png", "other")]);

    removeRunArtifacts(dataDirectory, RUN_ID);

    expect(listTree(dataDirectory)).toEqual([
      "artifacts",
      path.join("artifacts", OTHER_RUN_ID),
      path.join("artifacts", OTHER_RUN_ID, `${PNG_ID}.png`),
    ]);
  });

  it("throws for a run without a directory", () => {
    expect(() => removeRunArtifacts(dataDirectory, RUN_ID)).toThrow("ENOENT");
  });

  it.each(UNSAFE_IDS)("throws for the run id %j and changes nothing", (runId) => {
    writeRunArtifacts(dataDirectory, RUN_ID, sampleArtifacts());
    const before = listTree(root);

    expect(() => removeRunArtifacts(dataDirectory, runId)).toThrow(
      `The run id must be a lowercase UUID, got ${JSON.stringify(runId)}.`,
    );
    expect(listTree(root)).toEqual(before);
  });
});

describe("readArtifactFile", () => {
  it("reads the bytes of each image by its type", () => {
    writeRunArtifacts(dataDirectory, RUN_ID, sampleArtifacts());

    expect(readArtifactFile(dataDirectory, RUN_ID, PNG_ID, "image/png").toString()).toBe(
      "png bytes",
    );
    expect(readArtifactFile(dataDirectory, RUN_ID, JPEG_ID, "image/jpeg").toString()).toBe(
      "jpeg bytes",
    );
    expect(readArtifactFile(dataDirectory, RUN_ID, WEBP_ID, "image/webp").toString()).toBe(
      "webp bytes",
    );
  });

  it("reads the file of the given run", () => {
    writeRunArtifacts(dataDirectory, RUN_ID, [artifact(PNG_ID, "image/png", "this")]);
    writeRunArtifacts(dataDirectory, OTHER_RUN_ID, [artifact(PNG_ID, "image/png", "other")]);

    expect(readArtifactFile(dataDirectory, OTHER_RUN_ID, PNG_ID, "image/png").toString()).toBe(
      "other",
    );
  });

  it("throws for a missing file", () => {
    writeRunArtifacts(dataDirectory, RUN_ID, sampleArtifacts());

    expect(() => readArtifactFile(dataDirectory, RUN_ID, PNG_ID, "image/jpeg")).toThrow("ENOENT");
  });

  it.each(UNSAFE_IDS)("throws for the run id %j", (runId) => {
    expect(() => readArtifactFile(dataDirectory, runId, PNG_ID, "image/png")).toThrow(
      `The run id must be a lowercase UUID, got ${JSON.stringify(runId)}.`,
    );
  });

  it.each(UNSAFE_IDS)("throws for the artifact id %j", (artifactId) => {
    expect(() => readArtifactFile(dataDirectory, RUN_ID, artifactId, "image/png")).toThrow(
      `The artifact id must be a lowercase UUID, got ${JSON.stringify(artifactId)}.`,
    );
  });
});

describe("getDataDirectory", () => {
  it("returns the variable", () => {
    vi.stubEnv("PROOFBOARD_DATA_DIR", dataDirectory);

    expect(getDataDirectory()).toBe(dataDirectory);
  });

  it.each([undefined, "", "  "])("throws when the variable is %j", (value) => {
    vi.stubEnv("PROOFBOARD_DATA_DIR", value);

    expect(() => getDataDirectory()).toThrow("PROOFBOARD_DATA_DIR is not set.");
  });
});
