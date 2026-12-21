import type { Result } from "./result";

export const DATA_DIRECTORY_VARIABLE = "PROOFBOARD_DATA_DIR";

/**
 * The one rule for the value of `PROOFBOARD_DATA_DIR`. `db` and `storage` read
 * the variable and pass its value in; this module never reads `process.env`.
 * Whether the directory exists is checked by whoever opens it.
 */
export function parseDataDirectory(value: string | undefined): Result<string, string> {
  if (value === undefined || value.trim() === "") {
    return {
      ok: false,
      error: `${DATA_DIRECTORY_VARIABLE} is not set. Set it to an existing directory that holds the board's data.`,
    };
  }
  return { ok: true, value };
}
