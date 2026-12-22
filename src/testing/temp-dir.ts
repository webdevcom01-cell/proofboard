// Test-only helpers. This is the one place outside `storage` that touches the
// file system, so the db and app tests can work on a real database file.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

export function makeDirectory(target: string): void {
  mkdirSync(target);
}

export function writeTestFile(target: string, content: string | Uint8Array): void {
  writeFileSync(target, content);
}

export function removeTestFile(target: string): void {
  rmSync(target);
}

export function readTestFile(target: string): Buffer {
  return readFileSync(target);
}

/** Every file and directory below `directory`, as sorted relative paths. */
export function listTree(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" }).toSorted();
}
