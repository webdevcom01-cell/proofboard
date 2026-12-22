import { rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTempDirectory,
  makeDirectory,
  pathExists,
  removeTempDirectory,
} from "@/testing/temp-dir";
import { writeRunArtifacts } from "./artifacts";

// A file of its own: only here does `rmSync` fail. Every other call, including
// the removal of the temporary directory, goes to the real function.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, rmSync: vi.fn(actual.rmSync) };
});

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const PNG_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

let root: string;

beforeEach(() => {
  root = createTempDirectory();
  makeDirectory(path.join(root, "data"));
});

afterEach(() => {
  removeTempDirectory(root);
  expect(pathExists(root)).toBe(false);
});

describe("writeRunArtifacts", () => {
  it("throws both errors when a write fails and the removal fails too", () => {
    const removeError = new Error("cannot remove");
    vi.mocked(rmSync).mockImplementationOnce(() => {
      throw removeError;
    });
    const bytes = new TextEncoder().encode("png bytes");
    // The same id twice: the second write fails with EEXIST.
    const repeatedId = [
      { id: PNG_ID, mimeType: "image/png" as const, bytes },
      { id: PNG_ID, mimeType: "image/png" as const, bytes },
    ];

    let thrown: unknown;
    try {
      writeRunArtifacts(path.join(root, "data"), RUN_ID, repeatedId);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(AggregateError);
    const { errors } = thrown as AggregateError;
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatchObject({ code: "EEXIST" });
    expect(errors[1]).toBe(removeError);
  });
});
