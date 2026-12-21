import type { CheckInput, RunInput } from "@/domain/run-input";
import type { DatabaseConnection } from "./connection";

export type NewCheck = CheckInput & { readonly id: string };

export type NewRun = Omit<RunInput, "checks"> & {
  readonly id: string;
  /** ISO 8601 UTC. */
  readonly createdAt: string;
  readonly checks: readonly NewCheck[];
};

/** Inserts a run and its checks, all or nothing (R9). */
export function insertRun(database: DatabaseConnection, run: NewRun): void {
  const insertRunRow = database.prepare(
    `INSERT INTO runs (id, repo, branch, commit_sha, title, pr_url, testdiff, created_at)
     VALUES (@id, @repo, @branch, @commitSha, @title, @prUrl, @testdiff, @createdAt)`,
  );
  const insertCheckRow = database.prepare(
    `INSERT INTO checks (id, run_id, position, name, status, command, duration_ms, output_tail)
     VALUES (@id, @runId, @position, @name, @status, @command, @durationMs, @outputTail)`,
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
  });
  insertAll();
}
