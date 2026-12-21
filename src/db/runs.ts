import type { CheckInput, RunInput } from "@/domain/run-input";
import type { ImageType } from "@/domain/screenshots";
import type { DatabaseConnection } from "./connection";

export type NewCheck = CheckInput & { readonly id: string };

export interface NewArtifact {
  readonly id: string;
  /** As sent, for display only; never part of a path. */
  readonly originalName: string;
  /** Detected from the content. */
  readonly mimeType: ImageType;
  readonly sizeBytes: number;
  /** Lowercase hexadecimal. */
  readonly sha256: string;
}

export type NewRun = Omit<RunInput, "checks"> & {
  readonly id: string;
  /** ISO 8601 UTC. */
  readonly createdAt: string;
  readonly checks: readonly NewCheck[];
  /** In submission order. */
  readonly artifacts: readonly NewArtifact[];
};

/** Inserts a run, its checks and its artifact rows, all or nothing (R9). */
export function insertRun(database: DatabaseConnection, run: NewRun): void {
  const insertRunRow = database.prepare(
    `INSERT INTO runs (id, repo, branch, commit_sha, title, pr_url, testdiff, created_at)
     VALUES (@id, @repo, @branch, @commitSha, @title, @prUrl, @testdiff, @createdAt)`,
  );
  const insertCheckRow = database.prepare(
    `INSERT INTO checks (id, run_id, position, name, status, command, duration_ms, output_tail)
     VALUES (@id, @runId, @position, @name, @status, @command, @durationMs, @outputTail)`,
  );
  const insertArtifactRow = database.prepare(
    `INSERT INTO artifacts (id, run_id, position, original_name, mime_type, size_bytes, sha256)
     VALUES (@id, @runId, @position, @originalName, @mimeType, @sizeBytes, @sha256)`,
  );
  const insertAll = database.transaction(() => {
    insertRunRow.run({
      id: run.id,
      repo: run.repo,
      branch: run.branch,
      commitSha: run.commitSha,
      title: run.title,
      prUrl: run.prUrl ?? null,
      testdiff: run.testdiff ?? null,
      createdAt: run.createdAt,
    });
    for (const [position, check] of run.checks.entries()) {
      insertCheckRow.run({
        id: check.id,
        runId: run.id,
        position,
        name: check.name,
        status: check.status,
        command: check.command,
        durationMs: check.durationMs ?? null,
        outputTail: check.outputTail ?? null,
      });
    }
    for (const [position, artifact] of run.artifacts.entries()) {
      insertArtifactRow.run({
        id: artifact.id,
        runId: run.id,
        position,
        originalName: artifact.originalName,
        mimeType: artifact.mimeType,
        sizeBytes: artifact.sizeBytes,
        sha256: artifact.sha256,
      });
    }
  });
  insertAll();
}
