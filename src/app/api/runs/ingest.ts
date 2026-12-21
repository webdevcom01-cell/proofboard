import type { NewRun } from "@/db/runs";
import type { RunInput } from "@/domain/run-input";

/**
 * Turns a validated submission into a new run (R1): every call gets fresh ids
 * and its own creation time. The insert is passed in as the seam for the
 * storage failure test in Slice 5. The database rollback test does not use it:
 * it forces the failure with a SQLite trigger through the real `POST`.
 */
export function ingestRun(input: RunInput, insertRun: (run: NewRun) => void): { id: string } {
  const run: NewRun = {
    ...input,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    checks: input.checks.map((check) => ({ ...check, id: crypto.randomUUID() })),
    artifacts: [],
  };
  insertRun(run);
  return { id: run.id };
}
