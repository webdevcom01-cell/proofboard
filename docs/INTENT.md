# Proof Board: intent

Decided on 2026-12-21. Version 0.1.

## Problem

AI coding agents report "done" with evidence scattered across terminal output, a `testdiff` report and Playwright screenshots. Before approving a PR or task, Buky has to gather that evidence by hand and has no record of what was looked at or why something red was accepted.

## What Proof Board is

A local-first web app, used by one person on one machine, that collects the verification evidence of one agent run in one place and records the review decision on it.

A verifier script submits a run with one command. Buky opens the board, reads the evidence, and marks the run `approved` or `needs-fix` with a short note.

## Scope of v0.1

Two screens:

1. **Run list.** Filter by repo and by status (`pending`, `approved`, `needs-fix`, `all`).
2. **Run detail.** Checks (test, build, lint and so on), the `testdiff` report (`findings`, and `allowed` with reasons), screenshots, and the review decision.

One ingest endpoint, `POST /api/runs`, and one reference verifier script that uses it. No manual data entry.

## Product rules

### Run

- **R1. A run is an immutable snapshot** of one verifier execution. Every submission creates a new run. Nothing updates a run's evidence afterwards.
- **R2. A run identifies its subject** by `repo`, `branch`, full `commitSha` and `title`, with an optional `prUrl`.
- **R3. Superseded is derived, never stored.** A `pending` run is shown as superseded when a newer run exists for the same `repo` and `branch`. It is a label in the list and on the run page, not a fourth status.

### Evidence

- **R4. Checks are a free-form list.** Each has a name, a status (`passed`, `failed`, `skipped`), the command, and optionally a duration and the tail of its output. A run has at least one check. Full logs are not stored.
- **R5. The `testdiff` report is optional.** A run without one is accepted. The board always distinguishes "testdiff not submitted" from "testdiff reported 0 findings": the first is shown as "—", never as 0.
- **R6. Evidence for another commit is rejected.** A `testdiff` report whose `head.commit` differs from the run's `commitSha` fails the submission.
- **R7. A testdiff tool error is a failed check**, not a report. The run then carries no `testdiff` report.
- **R8. Screenshots are images only**: PNG, JPEG or WebP, checked by content, not by the declared type.
- **R9. Submission is all or nothing.** An invalid or failed submission leaves no run and no files behind.

### Decision

- **R10. One current decision per run**: `approved` or `needs-fix`, a note, and the time it was made. It can be changed. There is no decision history, and a decided run cannot go back to `pending`.
- **R11. When a note is required.**
  - `needs-fix`: always.
  - `approved`: when the run has a failed check, a non-empty `testdiff.findings`, or a stored `testdiff` report that cannot be read. The board shows such an approval as an override.
  - `approved` in every other case: optional.
- **R12. Allowed findings and skipped checks do not require a note**, but they are always visible, with their reasons.

### Access

- **R13. The app is reachable only from the same machine.** There are no accounts and no authentication. This is a deliberate exception to the "every endpoint has authentication and rate limiting" rule, and DESIGN.md section 6 describes what replaces it.

## Not in v0.1

- Authentication, user accounts, multi-user use.
- GitHub bot webhooks, PR comments, status checks.
- Submissions from another machine or from someone else's CI.
- Decision history, editing or deleting runs, artifact retention or cleanup.
- Pagination: the list shows at most 100 runs.
- Full log storage, video, traces, or artifacts other than screenshots.

## Done

v0.1 is done when typecheck, Biome, Vitest, the production build and the Playwright `/verify` flow are green, and `testdiff` reports no findings on the branch. DESIGN.md section 9 lists what each of them must prove.

## Known risks

- **The verifier is trusted.** Proof Board shows what the script sends. An agent that controls the script can send false evidence. v0.1 does not defend against this.
- **Localhost is not a security boundary by itself.** A web page open in the browser can send requests to a local port. R13 depends on the request checks in DESIGN.md section 6.
- **Data lives in one directory with no backup.** Losing it loses the runs and decisions.
