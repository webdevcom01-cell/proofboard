import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DATA_DIRECTORY_VARIABLE, parseDataDirectory } from "@/domain/data-directory";
import type { ImageType } from "@/domain/screenshots";

/** One image of a run, ready to be written. */
export interface ArtifactFile {
  readonly id: string;
  readonly mimeType: ImageType;
  readonly bytes: Uint8Array;
}

const ARTIFACTS_DIRECTORY = "artifacts";
const LOWERCASE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const EXTENSIONS: Readonly<Record<ImageType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/**
 * Every id becomes a path segment, so only a lowercase UUID is accepted. An
 * empty id or ".." would otherwise point at `artifacts` or the data directory.
 */
function requireUuid(id: string, label: string): void {
  if (!LOWERCASE_UUID.test(id)) {
    throw new Error(`The ${label} must be a lowercase UUID, got ${JSON.stringify(id)}.`);
  }
}

/** `artifacts` may already exist; the data directory above it is never created. */
function ensureArtifactsDirectory(dataDirectory: string): string {
  const directory = path.join(dataDirectory, ARTIFACTS_DIRECTORY);
  try {
    // Not recursive: a missing data directory must fail, not start an empty
    // board in a new place.
    mkdirSync(directory);
  } catch (err) {
    if (!(err instanceof Error && "code" in err && err.code === "EEXIST")) {
      throw err;
    }
  }
  return directory;
}

/** `<runDirectory>/<artifactId>.<ext>`, the one place that names an artifact file. */
function artifactFilePath(runDirectory: string, artifactId: string, mimeType: ImageType): string {
  // The path depends on PROOFBOARD_DATA_DIR and is known only at run time, so
  // the build must not trace the whole project for it.
  return path.join(/*turbopackIgnore: true*/ runDirectory, `${artifactId}.${EXTENSIONS[mimeType]}`);
}

function writeFiles(runDirectory: string, artifacts: readonly ArtifactFile[]): void {
  for (const artifact of artifacts) {
    const filePath = artifactFilePath(runDirectory, artifact.id, artifact.mimeType);
    writeFileSync(filePath, artifact.bytes, {
      flag: "wx",
      // Flushed before its row is inserted, so a crash is less likely to leave a
      // row whose image is incomplete. No test can observe this.
      flush: true,
    });
  }
}

/**
 * Writes the images of one run to `artifacts/<runId>/<artifactId>.<ext>`. The
 * run directory must not exist yet. If a write fails, the directory this call
 * created is removed before the error is thrown. No images, no file system access.
 */
export function writeRunArtifacts(
  dataDirectory: string,
  runId: string,
  artifacts: readonly ArtifactFile[],
): void {
  requireUuid(runId, "run id");
  for (const artifact of artifacts) {
    requireUuid(artifact.id, "artifact id");
  }
  if (artifacts.length === 0) {
    return;
  }
  const runDirectory = path.join(ensureArtifactsDirectory(dataDirectory), runId);
  // Outside the try: a directory that already exists belongs to someone else.
  mkdirSync(runDirectory);
  try {
    writeFiles(runDirectory, artifacts);
  } catch (writeError) {
    try {
      rmSync(runDirectory, { recursive: true });
    } catch (removeError) {
      throw new AggregateError(
        [writeError, removeError],
        `Cannot write the artifacts of run ${runId}, nor remove its directory.`,
      );
    }
    throw writeError;
  }
}

/** Removes `artifacts/<runId>` and its files. Never `artifacts` or the data directory. */
export function removeRunArtifacts(dataDirectory: string, runId: string): void {
  requireUuid(runId, "run id");
  rmSync(path.join(dataDirectory, ARTIFACTS_DIRECTORY, runId), { recursive: true });
}

/** Reads the bytes of `artifacts/<runId>/<artifactId>.<ext>`. Throws when the file is missing. */
export function readArtifactFile(
  dataDirectory: string,
  runId: string,
  artifactId: string,
  mimeType: ImageType,
): Buffer {
  requireUuid(runId, "run id");
  requireUuid(artifactId, "artifact id");
  const runDirectory = path.join(dataDirectory, ARTIFACTS_DIRECTORY, runId);
  return readFileSync(artifactFilePath(runDirectory, artifactId, mimeType));
}

/** Reads `PROOFBOARD_DATA_DIR` on use, never at import time: `next build` imports this module. */
export function getDataDirectory(): string {
  const dataDirectory = parseDataDirectory(process.env[DATA_DIRECTORY_VARIABLE]);
  if (!dataDirectory.ok) {
    throw new Error(dataDirectory.error);
  }
  return dataDirectory.value;
}
