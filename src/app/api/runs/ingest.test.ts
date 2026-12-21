import { afterEach, describe, expect, it, vi } from "vitest";
import type { NewRun } from "@/db/runs";
import { type IngestOperations, ingestRun } from "./ingest";
import type { Submission } from "./read-submission";

function submission(screenshotCount: number): Submission {
  return {
    run: {
      repo: "proofboard",
      branch: "main",
      commitSha: "0123456789abcdef0123456789abcdef01234567",
      title: "Store screenshots",
      checks: [{ name: "test", status: "passed", command: "npm test" }],
    },
    screenshots: Array.from({ length: screenshotCount }, (_, index) => ({
      name: `${index}.png`,
      mimeType: "image/png",
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, index]),
    })),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ingestRun", () => {
  it("writes the files under the run id before it inserts the rows", () => {
    const calls: string[] = [];
    let inserted: NewRun | undefined;
    const operations: IngestOperations = {
      writeArtifacts: (runId, artifacts) => {
        calls.push(`write ${runId} ${artifacts.map((artifact) => artifact.id).join(",")}`);
      },
      removeArtifacts: () => calls.push("remove"),
      insertRun: (run) => {
        inserted = run;
        calls.push(`insert ${run.id} ${run.artifacts.map((artifact) => artifact.id).join(",")}`);
      },
    };

    const { id } = ingestRun(submission(2), operations);

    const artifactIds = inserted?.artifacts.map((artifact) => artifact.id).join(",");
    expect(calls).toEqual([`write ${id} ${artifactIds}`, `insert ${id} ${artifactIds}`]);
  });

  it("does not insert when writing the files fails", () => {
    const writeError = new Error("disk full");
    const insertRun = vi.fn();
    const removeArtifacts = vi.fn();

    expect(() =>
      ingestRun(submission(1), {
        writeArtifacts: () => {
          throw writeError;
        },
        removeArtifacts,
        insertRun,
      }),
    ).toThrow(writeError);
    expect(insertRun).not.toHaveBeenCalled();
    expect(removeArtifacts).not.toHaveBeenCalled();
  });

  it("removes the files of the run when the insert fails", () => {
    const removeArtifacts = vi.fn();
    let writtenRunId: string | undefined;

    expect(() =>
      ingestRun(submission(1), {
        writeArtifacts: (runId) => {
          writtenRunId = runId;
        },
        removeArtifacts,
        insertRun: () => {
          throw new Error("insert failed");
        },
      }),
    ).toThrow("insert failed");
    expect(removeArtifacts).toHaveBeenCalledExactlyOnceWith(writtenRunId);
  });

  it("removes nothing when a run without screenshots fails to insert", () => {
    const removeArtifacts = vi.fn();

    expect(() =>
      ingestRun(submission(0), {
        writeArtifacts: () => undefined,
        removeArtifacts,
        insertRun: () => {
          throw new Error("insert failed");
        },
      }),
    ).toThrow("insert failed");
    expect(removeArtifacts).not.toHaveBeenCalled();
  });

  it("logs both errors when the removal fails too and throws the insert error", () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const insertError = new Error("insert failed");
    const removeError = new Error("remove failed");
    let thrown: unknown;

    try {
      ingestRun(submission(1), {
        writeArtifacts: () => undefined,
        removeArtifacts: () => {
          throw removeError;
        },
        insertRun: () => {
          throw insertError;
        },
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBe(insertError);
    expect(logError).toHaveBeenCalledOnce();
    expect(logError.mock.calls[0]?.[1]).toEqual({ insertError, removeError });
  });
});
