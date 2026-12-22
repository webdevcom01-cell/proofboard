# Proof Board: design

Decided on 2026-12-21. The product rules (R1-R13) are in INTENT.md; this document says how v0.1 implements them.

Anything marked UNVERIFIED was not checked against documentation or a running tool when this was written and must be checked before the code that depends on it.

## 1. Stack

Chosen and verified by Buky before this design:

- Next.js >= 16.5.3 (App Router), strict TypeScript, Node 22.22.3, `@types/node` ^22.0.0.
- SQLite through `better-sqlite3` 13.x. `.npmrc` sets `ignore-scripts=true`, because `npm ci` would otherwise run an implicit `node-gyp rebuild` for it, which downloads headers from nodejs.org although the package ships prebuilt binaries; a future dependency that needs its install script must be handled explicitly.
- Biome >= 2.6: `noRestrictedImports` for module boundaries, `noSkippedTests: "error"`, `noFocusedTests: "error"`.
- Vitest 5 for domain, database and handler tests.
- Playwright for `*.spec.ts` and the project `/verify` skill.
- `testdiff` v0.2 in this repo's CI, installed as the devDependency `"testdiff": "git+https://github.com/webdevcom01-cell/testdiff.git#v0.2.0"`.

Checked against the Next.js 16.4.5 documentation on 2026-12-21:

- `proxy.ts` replaces the deprecated `middleware.ts`. It sits next to `app` (project root or `src`), exports a function named `proxy`, takes a `config.matcher`, and can return a `Response` to end the request. One proxy file per project.
- `next dev` and `next start` bind to `0.0.0.0` by default. `-H <hostname>` and `-p <port>` change that.
- `cacheComponents` is a top-level option in `next.config.ts`.

### Cache Components

`cacheComponents: false`. This is a local app that always reads fresh data from SQLite, so nothing is cached or prerendered from the database.

Every page exports `export const dynamic = "force-dynamic"`, so it renders on every request: `/` and `/runs/[id]`. Checked against the Next.js 16.4.5 documentation on 2026-12-21: this route segment config is supported without Cache Components, and a route that exports it errors once `cacheComponents` is enabled, so the two settings go together. The production build in `/verify` proves it: a run submitted after the build must appear in the list.

## 2. Modules and boundaries

| Module | Holds | May import |
|---|---|---|
| `domain` | Types, input validation, the list filter, the note rule and the override label, the readable view of a stored `testdiff` report, image type detection, the local-request check, the check that a URL path decodes, the SHA-256 of bytes, the display format of a duration and a UTC time. No I/O | Nothing from the other three |
| `db` | Schema, queries, including superseded in the list and run queries. The only module that imports `better-sqlite3` | `domain` |
| `storage` | Artifact files: writing a run's images, reading one image, and removing a run's directory. The only module that imports `node:fs` | `domain` |
| `app` | Pages, route handlers, `proxy.ts`, the ingest orchestration | `domain`, `db`, `storage` |

`style.noRestrictedImports` enforces: `better-sqlite3` only in `db`, the file system modules only in `storage`, and `domain` imports none of the others. Pages and route handlers reach the database and the disk only through `db` and `storage`.

The rule is configured per layer through Biome `overrides`:

- `options.paths` restricts the packages: `better-sqlite3`, `fs`, `node:fs`, `fs/promises`, `node:fs/promises`.
- `options.patterns` restricts the imports between modules.

`src/testing` holds test-only helpers, such as the temporary data directory that the database and handler tests use. It is outside the four modules and is the one exception to the `node:fs` rule; only tests import it. The Biome plugin `biome/no-testing-imports.grit` enforces that: an import of `testing` from any file other than `*.test.ts` or `*.test.tsx` is an error. It is a plugin and not one more `noRestrictedImports` override, because a later override replaces the options of the earlier ones and would silently disable the layer boundaries.

A client component, a file with the `"use client"` directive, is named `*.client.tsx` and may import only `react`, `next/navigation` and `@/domain/note-rule`. Two Biome plugins enforce it: `biome/client-imports.grit` reports any other import source, static or dynamic, in a `*.client.tsx` file, and `biome/use-client-file-name.grit` reports a `"use client"` directive in a file with any other name, so no client component escapes the first rule. The name means nothing to Next.js; it only lets the rule find client files. The rule exists because the build does not catch the mistake: `next build` passes when a client component imports `node:crypto` or `Buffer` code (section 10), and that code would then be sent to the browser. They are plugins for the same reason as `no-testing-imports.grit`.

`db` and `storage` are the only modules that read `process.env`. Each reads `PROOFBOARD_DATA_DIR` itself and passes the value to one pure function in `domain`, `parseDataDirectory`, which returns a `Result`; `domain` never reads the environment.

Validation is hand-written and returns `Result`. No validation library.

```ts
type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };
```

## 3. Data

### Data directory

One required environment variable, `PROOFBOARD_DATA_DIR`. There is no default: without it the app does not serve data.

It is validated when the database or the storage is opened, never when a module is imported. `next build` imports the modules, so a check at import time would make the build require the variable.

```text
$PROOFBOARD_DATA_DIR/
  proofboard.db
  artifacts/<runId>/<artifactId>.<ext>
```

The data directory must already exist. The app does not create it: opening the database in a missing directory is an error.

Playwright isolates everything by pointing it at one temporary directory.

### Schema

One SQL string in `src/db/schema.ts` (a string, because `db` may not read files), applied when the database is first opened and `PRAGMA user_version` is behind. A `user_version` newer than the code knows is an error. No migration tool. Every connection runs `PRAGMA foreign_keys = ON` when it is opened.

```sql
CREATE TABLE runs (
  id            TEXT PRIMARY KEY,          -- crypto.randomUUID()
  repo          TEXT NOT NULL,
  branch        TEXT NOT NULL,
  commit_sha    TEXT NOT NULL,             -- 40 lowercase hex
  title         TEXT NOT NULL,
  pr_url        TEXT,
  testdiff      TEXT,                      -- raw report JSON, NULL when not submitted
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'needs-fix')),
  decision_note TEXT,
  decided_at    TEXT,
  created_at    TEXT NOT NULL              -- ISO 8601 UTC
);

CREATE TABLE checks (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id),
  position    INTEGER NOT NULL,            -- order in the submission
  name        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'skipped')),
  command     TEXT NOT NULL,
  duration_ms INTEGER,
  output_tail TEXT
);

CREATE TABLE artifacts (
  id            TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL REFERENCES runs(id),
  position      INTEGER NOT NULL,
  original_name TEXT NOT NULL,
  mime_type     TEXT NOT NULL,             -- detected from content
  size_bytes    INTEGER NOT NULL,
  sha256        TEXT NOT NULL
);

CREATE INDEX runs_repo_branch_created ON runs (repo, branch, created_at);
CREATE INDEX runs_status_created ON runs (status, created_at);
CREATE INDEX checks_run_position ON checks (run_id, position);
CREATE INDEX artifacts_run_position ON artifacts (run_id, position);
```

The `testdiff` report is stored raw in one column and parsed when read. It is not normalised into tables.

### Derived values

- **Superseded (R3):** a run is superseded when its status is `pending` and another run with the same `repo` and `branch`, whatever its status, is newer. Computed only in SQL, over all runs and not only the listed ones. The condition is defined once, in `src/db/superseded.ts`, and used by the list query and the run query.
- **Order of runs:** "newer" and "newest first" always compare `(created_at, rowid)`. `rowid` breaks the tie when two runs carry the same `created_at`, which happens when they arrive in the same millisecond (in Vitest, for example), so the order and the superseded label are deterministic.
- **Counts in the list:** failed checks, `findings`, `allowed` and screenshots are computed when read, not stored. The list query selects the stored `testdiff` text, and `domain` parses it and counts `findings` and `allowed`. SQLite JSON functions are not used for this: they fail with "malformed JSON" at about 1000 nesting levels, which a report accepted at ingest can have, so one such report would break the whole list.

## 4. Ingest: `POST /api/runs`

One `multipart/form-data` request:

| Part | Count | Content |
|---|---|---|
| `run` | exactly 1 | JSON, the `RunInput` below |
| `screenshot` | 0 to 20 | Image file, at most 10 MB each (10485760 bytes) |

```ts
type RunInput = {
  readonly repo: string;
  readonly branch: string;
  /** Lowercased, then must match ^[0-9a-f]{40}$. */
  readonly commitSha: string;
  readonly title: string;
  readonly prUrl?: string;
  /** At least one. */
  readonly checks: readonly CheckInput[];
  /** As sent. After validation the run carries it as compact JSON text. */
  readonly testdiff?: TestdiffReport;
};

type CheckInput = {
  readonly name: string;
  readonly status: "passed" | "failed" | "skipped";
  readonly command: string;
  /** When present: whole milliseconds, a safe integer >= 0. */
  readonly durationMs?: number;
  /** At most 65536 UTF-8 bytes. */
  readonly outputTail?: string;
};
```

`repo`, `branch`, `title`, `name` and `command` must be non-empty after trimming.

- The `run` part may be sent as text or as a file.
- Strings are stored as sent: nothing is trimmed or normalised, except `commitSha`, which is lowercased.
- Text that is not valid UTF-8, and a lone surrogate sent as a JSON `\u` escape, are stored with U+FFFD (`�`) in their place and are not rejected, so one bad byte in a command's output does not lose the whole run. This applies to the run, its checks and the decision note (section 5).
- `null` is invalid for an optional field; leave the field out instead.
- Unknown JSON fields are ignored.
- "Characters" in the limits below means the JavaScript string `length` (UTF-16 code units).

Limits:

| Field | Limit |
|---|---|
| `repo`, `branch`, `title`, check `name` | 200 characters each |
| `prUrl` | 500 characters, and it must start with `http://` or `https://`, in lowercase only |
| Check `command` | 2000 characters |
| `checks` | 1 to 50 per run |
| `outputTail` | 65536 bytes as UTF-8, measured with `Buffer.byteLength` |
| Decision `note` (section 5) | 2000 characters |

A value over its limit is rejected with 400. Nothing is truncated on the server.

### `testdiff` validation

The contract is <https://github.com/webdevcom01-cell/testdiff/blob/v0.2.0/docs/DESIGN.md>, section 2 "JSON report" and section 7.

`TestdiffReport` is the format that is sent. After validation the run carries the report as compact JSON text, `JSON.stringify` of the parsed report, and that text is what is stored in `runs.testdiff`.

```ts
/** What ingest requires. Everything else in the report is stored as sent. */
type TestdiffReport = {
  readonly schemaVersion: 1;
  readonly head: { readonly commit: string };
  readonly findings: readonly unknown[];
  readonly allowed: readonly unknown[];
};
```

- `schemaVersion` must be `1`, and `findings` and `allowed` must be arrays. A report without `allowed` (testdiff v0.1) is rejected.
- `head.commit` is lowercased, must match `^[0-9a-f]{40}$` (the same rule as `commitSha`), and must equal the lowercased `commitSha` (R6). It is lowercased only for the comparison and stored as sent.
- Unknown fields and unknown finding kinds are accepted, as the testdiff contract requires of consumers.
- `testdiff` may be absent; `null` is invalid. Every failure is 400 `invalid_run`, with a message that names the field, for example `testdiff.head.commit: ...`.
- The order of the checks: the shape, then the commit comparison, then the size.
- The report is at most 1048576 bytes, measured as the UTF-8 bytes of its compact JSON text, the text that is stored. Values are not changed, but whitespace of the sent report is not preserved, because the report is parsed and serialized again.
- `JSON.stringify` throws a `RangeError` on extremely deep nesting. That is a validation error, not a 500.

### Screenshot validation

The type comes from the file's first bytes, never from the declared `Content-Type`:

| Type | Signature |
|---|---|
| PNG | `89 50 4E 47 0D 0A 1A 0A` |
| JPEG | `FF D8 FF` |
| WebP | `RIFF` at offset 0 and `WEBP` at offset 8 |

Anything else is rejected. The detected type decides the stored `mime_type` and the file extension (`png`, `jpg`, `webp`). Only the signature is checked, never the whole image, so a damaged image with a valid signature is accepted.

Rules for the `screenshot` parts:

- At most 20 parts, each at most 10485760 bytes (10 MiB). Input shorter than a signature, including an empty file, is not an image.
- A `screenshot` part must be a file. Sent as a text field it is rejected.
- The file name must be non-empty after trimming and at most 255 characters. It is stored as sent, only for display, and never becomes part of a path.
- Every failure is 400 `invalid_screenshot`, with a message that names the file by position, for example `screenshot[2]: must be a PNG, JPEG or WebP image`. The count error names no position: `screenshot: send at most 20 files, got 21`.

### Order of work and rollback (R9)

1. Check the parts: one `run` part and only `screenshot` parts besides it.
2. Parse and validate the `run` part.
3. Check the number, names and sizes of the screenshots, without reading their content.
4. Read each screenshot and detect its type from its content.
5. Any failure so far returns 400, and nothing has been written.
6. Open the database. It is opened before any file is written, so a missing data directory or a broken database fails without leaving files behind.
7. Generate the run id and the artifact ids, and write the files to `artifacts/<runId>/`. Each file is flushed to disk before the rows are inserted, so a crash is less likely to leave a row whose image is incomplete. If a write fails, `storage` removes the run directory it created and the request returns 500.
8. In one transaction, insert the run, its checks and its artifact rows (`position` from 0 in submission order, name, detected type, size, SHA-256).
9. If step 8 fails, remove `artifacts/<runId>/` and return 500. If that removal fails too, both errors are logged and the response stays 500 `internal`.

A run without screenshots does not touch the file system: no `artifacts` directory is created.

Safety rules for the files:

1. **The app never creates `PROOFBOARD_DATA_DIR`,** not even indirectly. `artifacts` and `artifacts/<runId>` are created one level at a time with a plain `mkdir`, never recursively. An existing `artifacts` is fine; an existing `artifacts/<runId>` is an error. Otherwise a typo in the path would start an empty board in a new place and still answer 201.
2. **Every `storage` function checks that the run and artifact ids are lowercase UUIDs** before it builds a path, for writing, reading and removing. An empty id or `..` would otherwise point at `artifacts` or the data directory, and removing it would remove the images of every run.
3. **Only the directory this submission created is removed:** `artifacts/<runId>`, never `artifacts` or the data directory.

A process killed between steps 7 and 8 leaves files without a run. They are harmless and v0.1 has no cleaner.

The orchestration is a function in the `app` module, outside the route file, that takes the `db` and `storage` operations as arguments. That is the seam for the test of a failed removal. The rollback tests do not use it: they go through the real `POST`, one with a SQLite trigger that aborts on the second artifact row, one with an `artifacts` path that is a regular file.

### Responses

| Case | Status | Body |
|---|---|---|
| Created | 201 | `{ "id": "<runId>", "url": "/runs/<runId>" }` |
| Invalid input | 400 | `{ "error": { "code": "<code>", "message": "<what to fix>" } }` |
| Not a local request | 403 | `{ "error": { "code": "forbidden" } }` |
| Write failed | 500 | `{ "error": { "code": "internal" } }` |

The 400 codes:

| Code | Case |
|---|---|
| `invalid_request` | Content type, malformed multipart, missing, repeated or unknown parts |
| `invalid_json` | The `run` part is not valid JSON |
| `invalid_run` | The JSON breaks a run or check rule |
| `invalid_screenshot` | A `screenshot` part breaks a screenshot rule |

Error bodies never carry paths, SQL or stack traces. Those are logged on the server.

### Request body limit

Because `proxy.ts` exists, Next.js buffers only part of a request body: 10 MB by default (`experimental.proxyClientMaxBodySize`). `next.config.ts` sets it to 256 MB, because a valid submission can reach about 231 MB:

- the run alone can reach about 21 MB: JSON escapes a control character as 6 bytes, and 50 checks may each carry 65536 of them in `outputTail` (about 20 MB); a full `testdiff` report, sent as compact JSON, adds 1 MB;
- 20 screenshots of 10 MiB add about 210 MB.

A longer multipart body is cut, fails to parse and returns 400 `invalid_request`.

The request is buffered and parsed in memory, so one maximum request briefly needs about 1.3 GB of memory (measured on Linux). That is acceptable for one local user; it is the reason the limit is not higher.

## 5. Other endpoints and pages

### `POST /api/runs/[id]/decision`

JSON body `{ "status": "approved" | "needs-fix", "note"?: string }`, validated by `parseDecisionInput` in `src/domain/decision-input.ts`.

**Media type.** The request must be `application/json`; parameters such as `charset` are allowed and the type is compared without regard to case. Anything else, including `application/json-patch+json` and a missing `Content-Type`, is 400 `invalid_request`. The reason: a page on another local port may send `text/plain` without a CORS preflight. The `Origin` check (section 6) already refuses such a page; this rule is a second guard: for `application/json` the browser sends a preflight first, gets no CORS answer and never sends the request.

**Body.**

- `status` must be `approved` or `needs-fix`; `pending` and anything else are invalid, because a decided run cannot go back (R10).
- `note` is optional. When present it must be a string; `null` is invalid.
- The note is at most 2000 characters (the string `length`), checked before the blank check.
- A blank note, empty after trimming, counts as no note. Any other note is stored exactly as sent, with its spaces and line breaks.
- Unknown fields are ignored.

**Note rule (R11).** One function, `isNoteRequired` in `src/domain/note-rule.ts`, used by this handler and later by the form. The file has only type imports, so the browser can import it.

- `needs-fix`: a note is always required.
- `approved`: a note is required when the run has a `failed` check, its stored `testdiff` has a non-empty `findings`, or its stored `testdiff` report cannot be read, because an unreadable report may hide findings.
- Allowed entries, skipped checks and a report that was not submitted do not require a note (R12, R5).

The evidence is read by `findDecisionEvidence` in `src/db/decisions.ts`: this run's failed checks, and the stored report summarized in `domain`, never with SQLite JSON functions (section 3).

**Saving.** `saveDecision` sets `status`, `decision_note` and `decided_at` (ISO 8601 UTC) of this run in one `UPDATE`, overwriting any previous decision (R10). Without a note, `decision_note` becomes `NULL`, so the note of an earlier decision does not stay on the run. There is no transaction around the read and the update: the evidence never changes (R1). A superseded run can be decided like any other.

**Order of work:** the media type, the JSON, the body (400), then the run (404), then the note rule (400), then the update. So an invalid body for an unknown run is 400, and a valid `needs-fix` without a note for an unknown run is 404. The id from the request is only a SQL parameter.

| Case | Status | Body |
|---|---|---|
| Saved | 200 | `{ "id": "<runId>", "status": "<status>" }` |
| Not `application/json` | 400 | `{ "error": { "code": "invalid_request", "message": "Send the request as application/json." } }` |
| Not valid JSON, including an empty body | 400 | `{ "error": { "code": "invalid_json", "message": "The body must be valid JSON." } }` |
| The body breaks a rule above, or a required note is missing | 400 | `{ "error": { "code": "invalid_decision", "message": "<what to fix>" } }` |
| Unknown run, including an empty id and a real id in uppercase | 404 | `{ "error": { "code": "not_found" } }` |
| Not a local request | 403 | `{ "error": { "code": "forbidden" } }` |
| The data directory is missing or not configured, or the database fails; the directory is not created | 500 | `{ "error": { "code": "internal" } }` |

The reason for a 500 is logged on the server; the body never carries it.

### `GET /api/artifacts/[id]`

Looks the artifact up by id in the database and builds the file path from the stored run id, artifact id and type. The id from the request is used only as a SQL parameter; no part of the path comes from the request. `storage` checks both stored ids as lowercase UUIDs before it builds the path (section 4, safety rule 2).

The file must have the stored `size_bytes`, then its SHA-256 must equal the stored `sha256`. The size is checked first, because its log message is more precise; a changed byte keeps the size, so only the hash shows it. Ingest and this handler compute the hash with the same function in `domain` (`src/domain/sha256.ts`, a file of its own, so a client component that imports another `domain` file never pulls in `node:crypto`).

A found artifact returns 200 with the exact stored bytes and these headers:

| Header | Value | Why |
|---|---|---|
| `Content-Type` | The stored `mime_type` | The type detected at ingest (R8), never the declared one |
| `X-Content-Type-Options` | `nosniff` | The browser must not guess another type from the bytes |
| `Content-Security-Policy` | `default-src 'none'; sandbox` | Opened directly, the response runs no script and loads nothing |
| `Cross-Origin-Resource-Policy` | `same-origin` | A page of another origin, including another port on `127.0.0.1`, cannot embed the image. The `Origin` check (section 6) does not cover this, because a browser sends no `Origin` with an image request |
| `Cache-Control` | `private, no-store` | Evidence of a run is not kept in a cache |

`Content-Length` is not set. Next.js 16.5.3 removes it from a route handler's response in `next/dist/server/send-response.js` and answers with chunked encoding.

| Case | Status | Body |
|---|---|---|
| Found | 200 | The image |
| Unknown id, including any id that is not a lowercase UUID, an id with an extension and an id in uppercase | 404 | `{ "error": { "code": "not_found" } }` |
| Not a local request | 403 | `{ "error": { "code": "forbidden" } }` |
| The stored `mime_type` is not PNG, JPEG or WebP; the disk is not touched | 500 | `{ "error": { "code": "internal" } }` |
| The file is missing | 500 | `{ "error": { "code": "internal" } }` |
| The file size differs from the stored `size_bytes` | 500 | `{ "error": { "code": "internal" } }` |
| The file has the stored size, but its SHA-256 differs from the stored `sha256` | 500 | `{ "error": { "code": "internal" } }` |
| The data directory is missing or not configured; it is not created | 500 | `{ "error": { "code": "internal" } }` |

The reason for a 500 is logged on the server; the body never carries it.

### Run list (`/`)

- Filters live in URL search parameters: `repo`, and `status` with the values `pending` (default), `approved`, `needs-fix`, `all`.
- A missing, unknown or repeated `status` means `pending`.
- A missing, empty or repeated `repo` means all repos. Otherwise `repo` is an exact match.
- The repo filter offers the distinct `repo` values of existing runs. A `repo` without runs stays selected above the "No runs match these filters." message.
- Newest first, by `(created_at, rowid)` (section 3). At most 100 rows, no pagination.
- A row shows: repo, branch, short SHA, title, number of failed checks, number of `findings` and `allowed`, number of screenshots, status, the `override` label, and the superseded label.
- The `override` label sits next to an `approved` status when the approval needed a note under R11 (`isOverride` in `src/domain/note-rule.ts`, from the row's failed checks and `testdiff` counts).
- When the run has no `testdiff` report, the `findings` and `allowed` cells show "—", not 0 (R5).
- When the stored report cannot be read in the expected shape, both cells show "?". Each of the two cases has a `title` that explains it.
- The number of screenshots sits between "Allowed" and "Status". A run without screenshots shows 0.

### Run detail (`/runs/[id]`)

Server-rendered on every request. In the run list, the title links to it; the other cells are unchanged. Links are plain `<a>`, not `next/link`, which would prefetch run pages while the list is shown.

The run is read by `findRunDetail` in `db`. The id from the URL is only a SQL parameter. An unknown id, including one that is not a UUID, answers 404 with "Run not found" and a link to `/`.

In this order:

1. A link "All runs" to `/`, then the title as the only `h1`.
2. Repo, branch, the full commit SHA, the pull request link when present (`rel="noreferrer"`), the submission time as `2026-12-22 01:02:03 UTC` in a `<time>` element, the status, the `override` label as in the list, and the superseded label as in the list.
3. **Checks**, in submission order: name, status (`failed` in the failed style), the duration when present (0 is present), the command, and the output in a `<details>`, open for a failed check and closed for the others. Without an output nothing is shown; an empty output shows "The output is empty.". Skipped checks are always shown (R12).
4. **testdiff**: one sentence for "not submitted", "cannot be read", or the number of `findings` and `allowed` (R5). Below it, an unreadable report shows its stored text; a readable one shows every finding under "Findings", in the failed style, then every allowed entry under "Allowed" (R12), each in report order with its kind as a heading. A heading without entries is not shown.
5. **Screenshots**, in submission order, served by `GET /api/artifacts/[id]`: loaded lazily, linked to the original, with the original name as `alt` and as a caption. Without images, a sentence says so.
6. **Decision**: "No decision yet." for a pending run; otherwise "Decided" with the time in a `<time>` element and "Note" with the note in a `<pre>`, exactly as stored, or "No note.". Then the decision form, `src/app/runs/[id]/decision-form.client.tsx`:
   - A textarea labelled "Note", at most 2000 characters, starting with the current decision's note.
   - One sentence below it: "A note is required to approve this run: it has <reasons>." or "A note is optional to approve this run.", then "A note is always required for needs fix." The reasons, joined with ", ": `1 failed check` or `<n> failed checks`, `1 testdiff finding` or `<n> testdiff findings`, and `a testdiff report that cannot be read`.
   - Two submit buttons, "Approve" and "Needs fix", disabled while a request is in flight.
   - Before sending, a blank note where `isNoteRequired` asks for one shows "Approve: a note is required." or "Needs fix: a note is required." and sends nothing.
   - Otherwise it sends `POST /api/runs/<id>/decision` as `application/json` with `{ status, note }` and refreshes the page on success. A success also shows "The decision was saved: approved." or "The decision was saved: needs fix." in an element with `role="status"` inside the form, next to the buttons, and empties a note of only spaces, which the server stored as no note. A new submission clears that confirmation, so a failure never shows it. A failure shows the response's `error.message`, else "The decision was not saved (<code>).", else "The decision was not saved (HTTP <status>)."; a request that gets no answer shows "The decision was not saved: the board did not answer." The note stays in the field after every failure. The error is shown in an element with `role="alert"` inside the form.

The run query also returns the decision note and time when present, and the evidence of the note rule: the count of this run's failed checks and the summary of the stored report.

Durations: below 1000 ms `999 ms`; below one minute one decimal, cut and not rounded (59999 ms is `59.9 s`); otherwise `1 min 5 s`.

The `testdiff` view is built in `domain` by `viewTestdiff`, from the stored text, with the same reading and shape check as the list counts; `app` only renders it:

- Every finding shows its kind and `path`, with `:line` when it has one. The known kinds of testdiff v0.2.0 show their fields: `test-deleted` the test and where it was (`basePath:baseLine`), `test-disabled` the test, modifier and what it applies to, `only-added` the target's type and name, `expect-count-decreased` the test and the count before and after, `literal-changed` the test, matcher and the value before and after, `allow-missing-reason` the source. `file-deleted` shows nothing more.
- A finding of an unknown kind, or of a known kind with a required field missing or of the wrong type, is shown generically: `kind`, `path` and `line` when they have the right type, and its raw JSON. A finding that is not an object is only raw JSON. Unknown extra fields of a complete known kind are not shown, as the testdiff contract tells consumers.
- An allowed entry shows its finding, its reason and its source: a marker with path and line, or `.testdiff-allow` with its line. An entry without a finding object, a reason that is non-empty after trimming, or a known source is shown as raw JSON.
- Raw JSON is compact, never indented. A value nested too deeply for `JSON.stringify` shows a sentence instead.
- Every value of the report keeps its spaces and line breaks and wraps, so `"a b"` and `"a  b"` differ on the page.

Every submitted value is plain React text, as sent: no `dangerouslySetInnerHTML`, and terminal color codes are not removed. Commands and outputs keep their line breaks and wrap; long values and wide images never make the page wider than the window.

## 6. Access control without authentication (R13)

Three measures replace authentication. Rate limiting is left out on purpose: the only client is on the same machine.

1. **Bind to loopback.** Every start script passes `-H 127.0.0.1`, because Next.js binds to `0.0.0.0` by default.
2. **`Host` check on every request**, in `proxy.ts`. The proxy covers every route, not only `/api/*`, so the check also applies to the pages and to the artifacts. The hostname must be `127.0.0.1` or `localhost`. The port is not checked, so Playwright on its own port needs no exception. This is the defence against DNS rebinding, which can read as well as write. Next.js answers its own path normalization redirects (308, for example `/runs/` to `/runs`) before the proxy runs. They carry no data, and the redirect target is still checked.
3. **`Origin` check when the header is present.** Its hostname must be `127.0.0.1` or `localhost`, and its host and port must be exactly those of `Host`, compared without regard to case: only a page of the board itself passes. A page on another local port, such as another dev server, is refused, because it can send a multipart `POST /api/runs` without a CORS preflight. A request without `Origin` passes, so `curl` and the verifier script work.

Both headers are matched strictly, as whole strings: `localhost` or `127.0.0.1` with an optional port, and nothing else. So `[::1]`, a `Host` with a trailing slash, and an `Origin` of `null` or with a trailing slash are rejected, and the `Origin` scheme must be `http` or `https`.

A failed check returns 403.

Every response, including the proxy's 403 and 404 and the not-found page, carries `X-Frame-Options: DENY`, set for `/:path*` by `headers()` in `next.config.ts`. So no page of the board can be shown in a frame of another site, and a hidden frame cannot trick a click on a decision button. It is not a `Content-Security-Policy` with `frame-ancestors`: a CSP set in `next.config.ts` replaces the artifact route's own `default-src 'none'; sandbox` (section 10).

The decision is the function `isLocalRequest(host, origin)` in `domain`; `proxy.ts` only calls it. Both are tested.

After the access checks, the proxy answers 404 `{ "error": { "code": "not_found" } }` to a URL path that does not decode, such as `/runs/%zz`, because Next.js would answer 500 before any route runs. So a foreign `Host` or `Origin` still gets 403 whatever the path. The check is `isDecodablePath` in `domain`. A query string is not checked, because Next.js handles it.

## 7. Verifier script

`scripts/submit-run.mjs`: Node, no imports outside the Node standard library, configured only by command-line arguments. Proof Board uses it for its own runs.

Arguments:

| Argument | Meaning |
|---|---|
| `--url <url>` | Base URL of the board |
| `--repo <name>` | `repo` of the run |
| `--title <text>` | `title` of the run |
| `--check "<name>=<command>"` | One check; repeatable, at least one |
| `--base <ref>` | Run testdiff against this ref |
| `--screenshots <dir>` | Directory with the images to send |
| `--pr-url <url>` | `prUrl` of the run |
| `--testdiff-bin <path>` | The testdiff executable to use |

`branch` and `commitSha` are read from git in the current directory.

The script looks for testdiff in `node_modules/.bin/testdiff` of the current directory, then on `PATH`. `--testdiff-bin` overrides both.

Everything the board could reject in the arguments and the repository is checked before the first check runs, so a long run is never lost at the end. The images are read after the checks, because a check may make them; a testdiff report the board rejects, such as one for another commit (R6), is found only at the upload.

Steps:

1. **Arguments**, parsed strictly: an unknown option or a positional argument is an error. `--url`, `--repo` and `--title` are required, and `--url` must be an `http:` or `https:` URL. `--repo`, `--title`, each check name and each check command must be non-empty after trimming; `--repo`, `--title` and a check name are at most 200 characters, a command at most 2000. A `--check` is split at its first `=`; one without `=` is an error. There are 1 to 50 checks, or 1 to 49 with `--base`, because a failed testdiff adds one check and the board accepts at most 50. `--pr-url` must start with `http://` or `https://` and is at most 500 characters. With `--base`, the ref must be non-empty after trimming and the testdiff command `<bin> --base <ref>` at most 2000 characters.
2. **Screenshot folder**, with `--screenshots`: the path must be a directory. Its images are read only in step 8. The folder must be outside the repository or ignored by git, or the images a check writes there fail the re-check in step 7.
3. **Repository**: the current directory must be inside a git work tree with at least one commit, on a branch (`git symbolic-ref --short -q HEAD`, so a detached HEAD is an error) whose name is at most 200 characters, without uncommitted changes (`git status --porcelain` succeeds and prints nothing; ignored files do not count). A failed `git status`, such as one on an index git cannot read, prints nothing on stdout and is an error, not a clean tree. `commitSha` is `git rev-parse HEAD`, `branch` the symbolic ref.
4. **Board probe**: one `GET /` on `--url`. A network error or any status that is not 2xx stops the script. A board with a missing data directory answers 500 here.
5. **Checks**, in the given order, each through `/bin/sh` in the current directory as `exec 2>&1`, a newline and the command, with stdin closed and no time limit. Stdout and stderr arrive through one pipe, so their order is kept; read from two pipes it is lost. The output is read as it arrives and only its end is kept, then it is decoded as UTF-8, with U+FFFD for invalid bytes, and the decoded text is cut to at most 65536 UTF-8 bytes, never starting inside a character. The cut comes after decoding because an invalid byte decodes to 3 bytes: 70000 bytes `0xff` decode to 196608 bytes. Exit code 0 is `passed`; anything else, including a kill by a signal, is `failed`. `durationMs` is rounded to whole milliseconds. The `command` sent is the given command, without `exec 2>&1`. Color codes are not removed.
6. **testdiff**, only with `--base`: `<bin> --base <ref>`, run with a buffer far above 1 MB, because testdiff prints its report indented, about 1.35 times its compact size, so a report the board accepts can print over 1 MB.

| testdiff result | `testdiff` field | Extra check |
|---|---|---|
| Exit 0 or 1, stdout is a report whose compact form is at most 1048576 bytes | Parsed stdout | None |
| It could not start | Omitted | `testdiff could not run: <error message>` |
| Another exit code, or a signal | Omitted | Its stderr, or its stdout when stderr is empty, or `testdiff exited with <code>` when both are empty |
| Exit 0 or 1, stdout is not JSON | Omitted | A sentence saying so, then stderr |
| Exit 0 or 1, stdout is JSON but not a report: not an object, `schemaVersion` not 1, `head.commit` not a string, or `findings` or `allowed` not an array | Omitted | What is wrong, then stderr |
| Exit 0 or 1, compact JSON over 1048576 bytes | Omitted | The compact size and the limit |

   The extra check (R7) is `failed`, named `testdiff`, with the command `<bin> --base <ref>`, its duration, and its `outputTail` cut as in step 5. Without `--base`, testdiff is skipped and the field is omitted.
7. **Re-check**: the same HEAD, the same branch and still no uncommitted changes. A check that changes the tree or makes a commit would otherwise send evidence for another commit, so the script stops and says that nothing was sent.
8. **Screenshots**, after the checks, because a check may make them (Playwright, for example) and images read before the checks could be stale evidence of an older run. The folder must still be a directory. Only regular files whose name does not start with `.` and ends in `.png`, `.jpg`, `.jpeg` or `.webp`, in any case, are sent, in name order; subdirectories are not read. More than 20 such files, one over 10485760 bytes, or a name over 255 characters stops the script with exit 2, and nothing is sent. Every such image is sent, also one an earlier run left in the folder: the script cannot tell when an image was made, so the folder must be emptied before a run (README), or by a check before it takes new screenshots. Otherwise a check that fails before it takes them sends the old ones.
9. **Upload**: one multipart `POST /api/runs` with the `run` JSON (`repo`, `branch`, `commitSha`, `title`, `prUrl` when given, `checks`, `testdiff` when sent) and each image as a `screenshot` part with its file name.
10. **Output**: exactly four lines on stdout:

```text
checks: <passed> passed, <failed> failed
testdiff: <n> findings, <m> allowed
screenshots: <n>
http://127.0.0.1:3000/runs/<runId>
```

The second line is `testdiff: not run` without `--base`, and `testdiff: failed, see the testdiff check` when testdiff failed. The last line is the absolute URL of the run page.

Every failure prints exactly one line to stderr, `submit-run: <message>`, without a stack trace, and nothing to stdout. A rejected upload reads `the board rejected the run with <status> <code>: <message>`, taken from the error body when it has them.

| Exit code | Case |
|---|---|
| 0 | The board answered 201, even when a check failed or testdiff exited 1 |
| 1 | The board cannot be reached, answers anything but 2xx to the probe, or does not answer 201 to the upload; any unexpected error |
| 2 | Invalid arguments or repository state, before or after the checks |

The verdict on the evidence belongs to the board, not to the script.

The board must run from a folder other than the checkout the checks build in. A board served by `next start` from a folder where `next build` runs again answers 500 for a JS chunk of the run page.

## 8. Decisions

- **D1. Immutable runs, no upsert.** A re-run is new evidence for a possibly new commit. Updating in place would mix evidence from two executions under one decision.
- **D2. One multipart request.** Two steps or base64 in JSON would either need a half-created run or inflate the payload. One request keeps the verifier to one command and makes R9 possible.
- **D3. Raw `testdiff` JSON.** The report is a public contract owned by another tool, and it requires consumers to ignore what they do not know. Normalising it would tie this schema to that one.
- **D4. Mismatched commit is a 400, not a warning.** The script is ours, so a mismatch is a bug in it, and showing evidence for the wrong commit defeats the product.
- **D5. Decision as a Route Handler, not a Server Action.** Both mutations go through the same request checks and are tested the same way in Vitest.
- **D6. One data directory variable.** One temporary directory isolates a test run completely.
- **D7. Hand-written validation.** The payload is small; a library would be a dependency for a few functions.

## 9. Verification

### Vitest

- **Domain:** `RunInput` validation, the list filter, `testdiff` validation including commit comparison and case, the `testdiff` view (a real testdiff v0.2.0 report, each required field of each known kind missing or of the wrong type, findings and allowed entries of no known shape, the kind `__proto__`, 100000 nesting levels, and not submitted, unreadable and 0 findings as three cases), image type detection, the note rule (R11) for both decisions with no report, 0 findings, only allowed entries, a failed check, a finding, both, and an unreadable report, `isOverride` (the note rule for `approved` in each of those cases, never for `needs-fix` or `pending`), the decision input (every error message, 2000 and 2001 characters, `pending`, a note kept exactly as sent, a blank note as no note, an unknown field, and a body that is not an object), `isLocalRequest`, `isDecodablePath` (valid escapes, `%25` and an encoded `..%2F` accepted; a lone `%`, `%zz`, a cut escape and bytes that are not UTF-8 rejected), the SHA-256 of known inputs, the duration format at 0, 999, 1000, 59999, 60000 and 65000 ms, and the UTC time format.
- **Database:** against a database file in a temporary directory: schema creation, `foreign_keys` is on, list order and filters, superseded, the 100-row limit, counts, "—" versus 0. The run query: every field, absent optional fields, an empty output apart from an absent one, no checks or screenshots of another run, an unknown id, superseded for an older pending run, a newer run and a decided run, and the order by `position`, tested with the stored positions reversed so an order by `rowid` fails. The decision fields: a note returned exactly as stored, with leading spaces and a line break, and its time; no note for a decision without one; neither field for a pending run. The `evidence`: only this run's failed checks count, not skipped checks or another run's failed check, and an unreadable report reads as `unreadable`.
- **Handlers and proxy,** called directly with `Request` objects:
  - a valid submission creates the run, checks, artifact rows and files;
  - a forced file-write failure and a forced database failure each leave no row and no `artifacts/<runId>/`;
  - a file with an image `Content-Type` but other content is rejected;
  - a `testdiff` report for another commit, without `allowed`, or with another `schemaVersion` is rejected;
  - a foreign `Host` is rejected on GET and POST; a foreign `Origin` is rejected; no `Origin` passes; an `Origin` with the same host and port as `Host` passes, and a local `Origin` on another port or with the other hostname is rejected;
  - a local request for a path that does not decode answers 404 `not_found`, the same path with a foreign `Host` answers 403, and a path with a valid escape continues;
  - a `run` part sent as a file with an invalid byte in `outputTail` and a lone surrogate escape in the title is stored with U+FFFD in both places;
  - the artifact response carries the exact bytes, the detected type and all five headers of section 5, for each image type, for a file sent with a wrong declared type, and for each image of one run and of another run;
  - an unknown artifact id, `..`, `../../proofboard.db`, an empty id, a real id with an extension and a real id in uppercase answer 404;
  - a missing file, a shorter or longer file, a file of the stored size with one changed byte (logged as not matching its stored SHA-256), an unknown stored `mime_type` (logged as that type, not as a missing file) and a missing data directory (not created) answer 500 without a path in the body;
  - `storage` rejects every unsafe run id and artifact id when reading, with the UUID error;
  - for a missing data directory, the `storage` write error names `<dataDirectory>/artifacts`, the first directory that could not be created, not the run directory below it;
  - when a file write fails and removing the run directory fails too, `storage` throws an `AggregateError` with the write error, then the removal error;
  - the artifact route module exports only `GET`;
  - the decision handler changes exactly the three decision columns of that run, which has a PR link and a `testdiff` report, compared over all rows of `runs`, `checks` and `artifacts` with a second run on the board; a second decision replaces the first, with a new time and without the old note; an approval without a note is rejected for a failed check, a finding and an unreadable report, changes nothing, and succeeds with a note; a skipped check, allowed entries and a failed check of another run need no note; `needs-fix` without a note or with only whitespace is rejected and leaves the earlier decision as it was; a superseded run can be decided; `text/plain`, `application/x-www-form-urlencoded`, `multipart/form-data`, `application/json-patch+json` and a missing media type are rejected and change nothing, `Application/JSON; charset=utf-8` is accepted; an empty body and broken JSON are `invalid_json`; an unknown id, an empty id and a real id in uppercase answer 404 and change nothing; the body is checked before the run and the run before the note rule; a missing data directory answers 500 without a path in the body, is logged and is not created; a note with a lone surrogate escape is stored with U+FFFD in its place;
  - the decision route module exports only `POST`.
- **Scripts:** `dev` and `start` in `package.json` are the only scripts that start a Next.js server, and both pass `-H 127.0.0.1` (R13, section 6).

### Playwright `/verify`

Runs against the production build on its own port, bound to `127.0.0.1`, with a temporary `PROOFBOARD_DATA_DIR` and `reuseExistingServer: false`. Data is created only through the real `POST /api/runs`, never by writing to the database.

`e2e/artifacts.spec.ts`: an image sent through `POST /api/runs` loads in a page of the board; a page served from another origin (`127.0.0.1` on another port) cannot show it; a request for it with a foreign `Host` gets 403. The tests read the artifact id from the file name in `artifacts/<runId>/`.

`e2e/run-detail.spec.ts`: a run opened from the list by its title shows its checks in order, opens only the failed output, keeps an output's exact text (a leading empty line, a color code and a `<script>` tag), shows the captions, loads an image and logs no console error; the older pending run shows "superseded" and the newer one does not; an unknown id answers 404 and links back to the list; 200-character names, a 500-character `prUrl`, a 2000-character command, a 3000-character output without spaces, a 255-character image name and a 4000-pixel-wide image do not widen the page.

`e2e/testdiff-report.spec.ts`: a real testdiff v0.2.0 report shows all seven kinds, both reasons and both sources; a run without a report and one with 0 findings show different sentences and no entry headings; an unknown kind shows its raw JSON; `"a b"` and `"a  b"`, and the paths `a b.ts` and `a  b.ts`, differ in the rendered text, and a 3000-character value without spaces does not widen the page.

`e2e/decision.spec.ts`: each test uses a `repo` of its own and filters the list by it, because all specs share one database. A run approved through the API leaves the default list and is listed under `status=approved`. A page served from `127.0.0.1` on another port tries to approve a run with `fetch`, as `application/json` and as `text/plain`: both fetches fail in the page and the run is still pending in the list. The result is judged by the list, because Playwright does not report these blocked responses. A decision with a foreign `Host`, and one with a foreign `Origin`, answer 403 and the run stays pending.

`e2e/submit-origin.spec.ts`: a page of the board sends a run as multipart with a `no-cors` fetch and the run is listed; a page served from `127.0.0.1` on another port sends the same request and no run is listed. The result is judged by the list, because the response cannot be read across origins.

`e2e/decision-form.spec.ts`: each test uses a `repo` of its own. A run that needs no note says so and is approved without one, shows "No note." and is listed under `status=approved` without `override`. A run with a failed check and 2 findings names both in the sentence, refuses an approval without a note without sending a `POST`, and with a note reads `approved override` on its page and in the list. A `needs-fix` note with leading spaces, a tab and double spaces is shown exactly as typed, also after a reload. A decision answered with 500 `internal` (through `page.route`) shows "The decision was not saved (internal).", keeps the note and the `pending` status, and enables the buttons again, without a confirmation. An approval and then a needs-fix decision each show their confirmation next to the buttons, and a later failed decision takes it away. A note of only spaces is gone from the field once the approval is saved, and the page shows "No note.". While a decision is held in flight (through `page.route`), both buttons are disabled; once it is answered they are enabled again. A run opened from the filtered list and approved is gone from the list after the browser's Back. A page served from `127.0.0.1` on another port cannot show the run page in an `<iframe>`. The run page answers with `X-Frame-Options: DENY`, and an artifact keeps exactly `Content-Security-Policy: default-src 'none'; sandbox` and has `X-Frame-Options: DENY` too; this is the only test that sees the config's headers together with the route's. The proxy's 404 for `/runs/%zz`, its 403 for a foreign `Host` and the not-found page of an unknown run each carry exactly one `X-Frame-Options: DENY` (section 6).

`e2e/request-path.spec.ts`: `GET` `/runs/%zz`, `/runs/%E0%A4%A`, `/api/artifacts/%FF` and `/%`, and a valid decision sent to `/api/runs/%zz/decision`, answer 404 `not_found` as JSON; `/runs/%zz` with a foreign `Host` answers 403. It is the test that shows Next.js no longer answers 500, because Vitest calls the proxy directly and never reaches Next.js.

`e2e/submit-run.spec.ts` runs the script with an async `spawn` against the production build, each test in a git repository of its own in a temporary directory, with the real testdiff given by `--testdiff-bin`, and fake testdiff executables committed into the repository. The script and the checks it runs get the test's environment without `NO_COLOR` and `FORCE_COLOR`, because when both are set Node prints a warning on stderr in every process. A clean branch with a PR URL, `--base`, four checks (stdout and stderr interleaved, `exit 3`, `kill -9 $$`, and `cat`, which ends only because stdin is closed) and a folder with `b.PNG`, `._b.png`, `.DS_Store` and `notes.txt`, plus a fifth check that writes `c.png` into it, prints the four lines and shows the full SHA, the branch, the PR link, the checks in order, the interleaved output exactly, and the two images `b.PNG` and `c.png`. Outputs of 5000000 `x` then `č`, 70000 bytes `0xff`, `a`, 70000 `x` then `😀`, and 30000 `€` are stored exactly 65536, 65535, 65536 and 65535 UTF-8 bytes long, ending in `xč`, only U+FFFD, ending in `x😀`, and only `€`. A report of 9000 findings printed over 1 MB is sent. A missing ref, a missing executable, output that is not JSON, a report over 1 MB compact, JSON `null`, a report with `schemaVersion` 2, and an error printed only on stdout with exit 2 each become a failed `testdiff` check and no report. Invalid arguments and repository states, a repository whose index git cannot read among them, are refused with exit 2 and one stderr line, those found before the checks without running any check (a marker file proves it), and leave no run. 21 images in the folder are refused with exit 2 after the checks and leave no run. A closed port and a board answering 500 to the probe exit 1 before any check; a report for another commit gets 400 `invalid_run` and exit 1. 50 checks without `--base` and 49 with it are sent.

Flow: `e2e/flow.spec.ts` walks the whole flow in one test, through the real script and the real testdiff, in a git repository of its own on `feat/flow` whose HEAD deletes one test since the tag `base`. The script sends a run with `--base`, a check that writes `shots/home.png` and a failing `unit` check, and prints `checks: 1 passed, 1 failed`, `testdiff: 1 findings, 0 allowed` and `screenshots: 1`; it then sends a pending run of a second repo. The list shows both as pending, and the `Repo` filter leaves only the first, with the short SHA of HEAD. Its title opens the run page with the full SHA, the checks in order, the `test-deleted` finding and the image loaded. An approval with a note shows the note and `approved override`; back on `All runs` the run has left the pending list and is listed under `Approved` with `override`. The run of the second repo is there because with a single run on the board the test still passes when the repo filter is ignored.

### Done

Typecheck, Biome, Vitest, `next build` and `/verify` are green, and `testdiff` reports no findings on the branch.

## 10. Open details

No open design decisions.

Confirmed in Slice 0 (2026-12-21):

- **Biome boundaries.** Biome 2.6.11 accepts the `noRestrictedImports` configuration in section 2 (`options.paths` and `options.patterns` inside `overrides`) and reports a forbidden import in each of the four layers, for both `@/db/...` and `../db/...` specifiers.
- **testdiff from GitHub.** Installing the devDependency in section 1 puts a working `testdiff` executable in `node_modules/.bin`.

Confirmed in Slice 2 (2026-12-21):

- **Build without the variable.** With `PROOFBOARD_DATA_DIR` unset, `next build` (Next.js 16.5.3) passes and lists `/api/runs` as a dynamic route, now that `db` reads the variable. The server built that way starts, and a valid `POST /api/runs` returns 500 `internal`. `storage` does not exist yet, so Slice 5 repeats the check.

Confirmed in Slice 5A (2026-12-22):

- **Build without the variable, with `storage`.** With `PROOFBOARD_DATA_DIR` unset, `next build` passes, now that `storage` reads the variable as well.

Confirmed in Slice 6A (2026-12-22):

- **Build without the variable, with the run page.** With `PROOFBOARD_DATA_DIR` unset, `next build` passes and lists `/runs/[id]` as a dynamic route.

Confirmed in Slice 7B (2026-12-22):

- **The build does not guard the client boundary.** With Next.js 16.5.3, `next build` passes when a client component imports `@/domain/sha256` (`node:crypto`) or `@/domain/testdiff-report` (`Buffer`). That is why the two plugins in section 2 exist.
- **A CSP in `next.config.ts` replaces the route's.** Measured on a copy of `main`: a `Content-Security-Policy` set in `next.config.ts` replaces the artifact route's `default-src 'none'; sandbox`, and every existing test still passes. That is why frames are refused with `X-Frame-Options` (section 6).

Confirmed in Slice 8A (2026-12-22), with Node 22.22.3, Next.js 16.5.3, testdiff v0.2.0 and the production build:

- **`spawnSync` and a large output.** With its default `maxBuffer`, `spawnSync` fails with `ENOBUFS` on 5 MB of output and reports no exit code. That is why the checks are read as a stream.
- **Cutting raw bytes is not enough.** Keeping the last 65536 raw bytes fails: 70000 bytes `0xff` decode to 196608 bytes of U+FFFD, and the board rejects the whole run with 400. The script cuts after decoding (section 7, step 5).
- **Two pipes lose the order.** Reading stdout and stderr from two pipes gives `out1 out2 … err1 err2`. With `exec 2>&1` before the command the order is kept and the exit code is unchanged.
- **testdiff prints its report indented** by 2 spaces, about 1.35 times its compact size (384 against 285 bytes for a one-finding report). So a report the board accepts, at most 1048576 bytes compact, can be over the default `maxBuffer` of 1 MB as printed.
- **A board with a missing data directory** answers 500 to `GET /`, so the probe catches it before any check runs.
- **No color codes when piped.** `vitest`, `biome`, `tsc`, `next build` and `playwright` print none when their output is piped, so the script removes none.
- **A rebuild under a running board.** When `next build` runs with changed code in the folder a board is served from, that board answers 500 for a JS chunk of the run page. The board must run from a separate folder (section 7).

Confirmed in Slice 8B (2026-12-22), on Linux with Node 22.22.3:

- **The README, followed literally.** A board cloned into a folder of its own, `npm ci`, `npm run build` and `npm run start` with `PROOFBOARD_DATA_DIR` answered on `http://127.0.0.1:3000`. `PROOFBOARD_DATA_DIR` uses `$HOME`, not `~`, because a `~` after `=` is not expanded by every shell. A fresh clone needs `npx playwright install chromium` before `npm run test:e2e`, as CI does.
- **Proof Board's own run.** The command in the README (typecheck, lint, test, `test:e2e`, `--base origin/main`) took 28 s, printed `checks: 4 passed, 0 failed` and `testdiff: 0 findings, 0 allowed`, and exited 0. The board in its own folder kept serving every page and JS chunk (200) while `test:e2e` built the checkout.
- **One run does not test the repo filter.** A flow test with a single run on the board still passes when the repo filter is broken. A second pending run of another repo makes the filter check real (section 9).

Confirmed in the R1-R13 check (2026-12-22), by changing the code on purpose, one rule at a time:

- **Every rule is guarded by a test.** 38 deliberate changes, at least one per rule, each failed Vitest or Playwright, after the two tests below were added.
- **A decision could have cleared evidence unnoticed.** A decision that also set `testdiff` or `pr_url` to `NULL` passed every test, because the decided run had neither. The decided run now has both.
- **The bind address had no test.** `start` without `-H 127.0.0.1` passed every test, because the browser tests reach the board on `127.0.0.1` either way, and no test runs `dev`. A Vitest test now reads the scripts in `package.json`.

Confirmed in the mentor's review (2026-12-22):

- **A page on another port could send a run.** While the `Origin` port was not checked, a page served from `127.0.0.1:9999` sent a multipart `POST /api/runs` with a `no-cors` fetch, without a preflight, and the run was listed; `curl` with that `Origin` got 201. The `Origin` must now match `Host` (section 6).
- **A report of another shape lost the whole run.** A testdiff that printed valid JSON of another shape, such as `null` or a report with `schemaVersion` 2, was sent as the report, and the board rejected the run with 400. The script now checks the shape the board requires and makes such output a failed `testdiff` check (section 7, step 6). An error printed only on stdout is kept in that check too.
- **A failed `git status` read as a clean tree.** On an index git cannot read, `git status --porcelain` fails and prints nothing on stdout, and the script ran the checks. It now refuses with exit 2 (section 7, step 3).
- **The cut test allowed any shorter tail.** A cut that kept 10 bytes instead of 65536 passed the test, which checked only the upper bound. It now checks the exact lengths.
- **The script tests depended on the environment.** With `NO_COLOR` and `FORCE_COLOR` both set, all 10 tests that run the script failed on Node's warning. The tests now run the script without them.
- **An old image was sent with a new run.** An image left in the `--screenshots` folder by an earlier run is sent with the next one, also when its screenshot check fails first. The script cannot tell when an image was made, so the README says to empty the folder before each run (section 7, step 8).
- **A saved decision gave no sign.** After a successful decision the page refreshed, but the form looked the same: the new status sits at the top of the page and the decision facts above the form, out of view next to the buttons. On the first real run on a Mac, an approval looked as if nothing had happened. The form now confirms each saved decision next to the buttons (section 5).
- **A note of only spaces stayed in the field.** The server stores it as no note, but the field kept the spaces after the refresh. The field is now emptied when such a note is saved (section 5).
