---
name: verify
description: Run the Playwright end-to-end suite against the production build of Proof Board and report the real result of every test. Use when asked to verify the app in a real browser, or for "/verify".
---

# Verify

Proves the app in a real browser against the production build (DESIGN.md section 9).

## Steps

1. From the repository root, run:

   ```sh
   npm run test:e2e
   ```

   It builds the app, starts it on `127.0.0.1:3211` with a temporary
   `PROOFBOARD_DATA_DIR`, runs every `e2e/*.spec.ts` in Chromium and removes the
   directory afterwards. Port 3211 must be free.

2. Report the result of every test by name: passed, failed or did not run. Copy
   it from the output of this run; never from memory or an earlier run. For a
   failed test, include the error and the path of its `error-context.md`.

3. Report the totals line and the exit code.

## Rules

- If Chromium cannot start (for example inside a sandbox), do not work around
  it. Report the suite as UNVERIFIED, quote the launch error, and give the user
  the command to run themselves.
- If the build fails, report that and stop: no test ran.
- Do not retry a failed test, skip it, or change a test to make it pass.
- Do not reuse a running server; `reuseExistingServer` is `false` on purpose.
