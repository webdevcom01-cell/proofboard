import { describe, expect, it } from "vitest";
import { parseDecisionInput } from "./decision-input";

const INVALID_STATUS = 'status: must be "approved" or "needs-fix"';
const INVALID_NOTE = "note: must be a string when present";

function expectError(input: unknown, error: string): void {
  expect(parseDecisionInput(input)).toEqual({ ok: false, error });
}

describe("parseDecisionInput: valid input", () => {
  it.each(["approved", "needs-fix"])("accepts %s without a note", (status) => {
    expect(parseDecisionInput({ status })).toEqual({ ok: true, value: { status } });
  });

  it("keeps a note exactly as sent, with leading spaces and line breaks", () => {
    const note = "  first line\r\n\tsecond line \n";

    expect(parseDecisionInput({ status: "needs-fix", note })).toEqual({
      ok: true,
      value: { status: "needs-fix", note },
    });
  });

  it.each(["", " ", " \n\t\r\n "])("returns the blank note %j as no note", (note) => {
    expect(parseDecisionInput({ status: "approved", note })).toEqual({
      ok: true,
      value: { status: "approved" },
    });
  });

  it("accepts a note of 2000 characters", () => {
    const note = "x".repeat(2000);

    expect(parseDecisionInput({ status: "approved", note })).toEqual({
      ok: true,
      value: { status: "approved", note },
    });
  });

  it("ignores an unknown field", () => {
    expect(parseDecisionInput({ status: "approved", note: "ok", extra: true })).toEqual({
      ok: true,
      value: { status: "approved", note: "ok" },
    });
  });
});

describe("parseDecisionInput: invalid input", () => {
  it.each([null, [], ["approved"], "approved", 1])("rejects the body %j", (body) => {
    expectError(body, "The body must be a JSON object.");
  });

  it.each([
    ["missing", {}],
    ["pending", { status: "pending" }],
    ["in another case", { status: "Approved" }],
    ["a number", { status: 1 }],
    ["null", { status: null }],
  ])("rejects a status that is %s", (_case, body) => {
    expectError(body, INVALID_STATUS);
  });

  it.each([null, 1, true, [], {}])("rejects the note %j", (note) => {
    expectError({ status: "approved", note }, INVALID_NOTE);
  });

  it("rejects a note of 2001 characters", () => {
    expectError(
      { status: "approved", note: "x".repeat(2001) },
      "note: must be at most 2000 characters, got 2001",
    );
  });

  it("checks the length before the blank check", () => {
    expectError(
      { status: "needs-fix", note: " ".repeat(2001) },
      "note: must be at most 2000 characters, got 2001",
    );
  });
});
