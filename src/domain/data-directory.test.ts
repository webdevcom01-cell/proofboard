import { describe, expect, it } from "vitest";
import { parseDataDirectory } from "./data-directory";

describe("parseDataDirectory", () => {
  it.each(["/var/proofboard", " /path with spaces ", "relative/dir"])(
    "keeps %j as sent",
    (value) => {
      expect(parseDataDirectory(value)).toEqual({ ok: true, value });
    },
  );

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["blank", " \t\n"],
  ])("rejects a %s value", (_case, value) => {
    expect(parseDataDirectory(value)).toEqual({
      ok: false,
      error:
        "PROOFBOARD_DATA_DIR is not set. Set it to an existing directory that holds the board's data.",
    });
  });
});
