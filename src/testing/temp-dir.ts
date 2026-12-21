// Test-only helpers. This is the one place outside `storage` that touches the
// file system, so the db and app tests can work on a real database file.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export function createTempDirectory(): string {
  return mkdtempSync(path.join(tmpdir(), "proofboard-test-"));
}

export function removeTempDirectory(directory: string): void {
  rmSync(directory, { recursive: true, force: true });
}

export function pathExists(target: string): boolean {
  return existsSync(target);
}
