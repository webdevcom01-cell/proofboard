import { describe, expect, it } from "vitest";
import { parseRunFilter } from "./run-filter";

describe("parseRunFilter: status", () => {
  it.each(["pending", "approved", "needs-fix", "all"])("keeps %j", (status) => {
    expect(parseRunFilter({ status }).status).toBe(status);
  });

  it("falls back to pending when status is missing", () => {
    expect(parseRunFilter({}).status).toBe("pending");
    expect(parseRunFilter({ status: undefined }).status).toBe("pending");
  });

  it.each(["", "PENDING", "superseded", "needs fix", " all", "toString"])(
    "falls back to pending for the unknown value %j",
    (status) => {
      expect(parseRunFilter({ status }).status).toBe("pending");
    },
  );

  it.each([[["approved", "all"]], [["approved", "approved"]], [["approved"]], [[]]])(
    "falls back to pending for the repeated value %j",
    (status) => {
      expect(parseRunFilter({ status }).status).toBe("pending");
    },
  );
});

describe("parseRunFilter: repo", () => {
  it("means all repos when repo is missing", () => {
    expect(parseRunFilter({}).repo).toBeUndefined();
    expect(parseRunFilter({ repo: undefined }).repo).toBeUndefined();
  });

  it("means all repos when repo is empty", () => {
    expect(parseRunFilter({ repo: "" }).repo).toBeUndefined();
  });

  it.each([[["proofboard", "testdiff"]], [["proofboard", "proofboard"]], [["proofboard"]], [[]]])(
    "means all repos for the repeated value %j",
    (repo) => {
      expect(parseRunFilter({ repo }).repo).toBeUndefined();
    },
  );

  it.each(["proofboard", " proofboard ", " ", "all", "Proofboard", "'; DROP TABLE runs; --"])(
    "keeps %j exactly as sent",
    (repo) => {
      expect(parseRunFilter({ repo }).repo).toBe(repo);
    },
  );
});

describe("parseRunFilter", () => {
  it("reads both parameters and ignores the others", () => {
    expect(parseRunFilter({ status: "all", repo: "proofboard", page: "2" })).toEqual({
      status: "all",
      repo: "proofboard",
    });
  });
});
