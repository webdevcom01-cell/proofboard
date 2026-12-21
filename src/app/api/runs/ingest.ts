import type { NewRun } from "@/db/runs";
import type { RunInput } from "@/domain/run-input";

/**
 * Turns a validated submission into a new run (R1): every call gets fresh ids
 * and its own creation time. The insert is passed in, so a test can make the
 * write fail.
 */
export function ingestRun(input: RunInput, insertRun: (run: NewRun) => void): { id: string } {
  const run: NewRun = {
    ...input,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    checks: input.checks.map((check) => ({ ...check, id: crypto.randomUUID() })),
  };
  insertRun(run);
  return { id: run.id };
}
