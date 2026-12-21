import { createHash } from "node:crypto";
import type { NewArtifact, NewRun } from "@/db/runs";
import type { ArtifactFile } from "@/storage/artifacts";
import type { Screenshot, Submission } from "./read-submission";

/** The writes of one submission, passed in so a test can make each of them fail. */
export interface IngestOperations {
  readonly writeArtifacts: (runId: string, artifacts: readonly ArtifactFile[]) => void;
  readonly removeArtifacts: (runId: string) => void;
  readonly insertRun: (run: NewRun) => void;
}

type IdentifiedScreenshot = Screenshot & { readonly id: string };

function toArtifactRow(screenshot: IdentifiedScreenshot): NewArtifact {
  return {
    id: screenshot.id,
    originalName: screenshot.name,
    mimeType: screenshot.mimeType,
    sizeBytes: screenshot.bytes.byteLength,
    sha256: createHash("sha256").update(screenshot.bytes).digest("hex"),
  };
}

/**
 * Removes the files of a run whose insert failed. A failed removal is logged
 * together with the insert error, and the caller still throws the insert error.
 */
function removeAfterFailedInsert(
  operations: IngestOperations,
  runId: string,
  insertError: unknown,
): void {
  try {
    operations.removeArtifacts(runId);
  } catch (removeError) {
    console.error(`Cannot remove the artifacts of run ${runId} after its insert failed`, {
      insertError,
      removeError,
    });
  }
}

/**
 * Turns a validated submission into a new run (R1): every call gets fresh ids
 * and its own creation time. The files are written first, then the rows in one
 * transaction; if the insert fails, the files are removed again (R9). Storage
 * removes its own directory when a file write fails.
 */
export function ingestRun(submission: Submission, operations: IngestOperations): { id: string } {
  const screenshots = submission.screenshots.map((screenshot) => ({
    ...screenshot,
    id: crypto.randomUUID(),
  }));
  const run: NewRun = {
    ...submission.run,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    checks: submission.run.checks.map((check) => ({ ...check, id: crypto.randomUUID() })),
    artifacts: screenshots.map(toArtifactRow),
  };
  operations.writeArtifacts(
    run.id,
    screenshots.map(({ id, mimeType, bytes }) => ({ id, mimeType, bytes })),
  );
  try {
    operations.insertRun(run);
  } catch (insertError) {
    // Without images this submission created no directory, so there is nothing to remove.
    if (screenshots.length > 0) {
      removeAfterFailedInsert(operations, run.id, insertError);
    }
    throw insertError;
  }
  return { id: run.id };
}
