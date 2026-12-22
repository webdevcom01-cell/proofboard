# Proof Board

A local-first board for the evidence of AI-assisted work. A verifier script sends one run with one command: the checks it ran (test, build, lint and so on), the `testdiff` report and screenshots. You open the board, read the evidence and mark the run `approved` or `needs-fix` with a note.

Version 0.1: one person, one machine, no accounts. The rules are in [docs/INTENT.md](docs/INTENT.md), the design in [docs/DESIGN.md](docs/DESIGN.md).

## Requirements

- Node.js 22.22.3 or newer 22.x, npm 10.9 or newer
- git

## Run the board

Run the board from a folder of its own, not from a checkout you work in. A `next build` in the folder the board runs from replaces the files it serves, and pages of the running board break (DESIGN.md section 10).

```sh
git clone https://github.com/webdevcom01-cell/proofboard.git ~/Projects/proofboard-board
cd ~/Projects/proofboard-board
npm ci
npm run build
mkdir -p ~/Projects/proofboard-data
PROOFBOARD_DATA_DIR="$HOME/Projects/proofboard-data" npm run start
```

The board answers on <http://127.0.0.1:3000>, only from this machine. `PROOFBOARD_DATA_DIR` must exist; the board never creates it. It holds the database and the images, and nothing backs it up: copy the folder while the board is stopped to keep a copy.

To update the board: stop it, then `git pull`, `npm ci`, `npm run build` and start it again.

## Send a run

From the repository whose work you want to check, on a branch, with everything committed:

```sh
node ~/Projects/proofboard-board/scripts/submit-run.mjs \
  --url http://127.0.0.1:3000 \
  --repo my-app \
  --title "Add the login page" \
  --check "test=npm test" \
  --check "build=npm run build" \
  --base origin/main \
  --screenshots shots
```

- Each `--check "name=command"` runs in the current folder, through the shell. A failing check is evidence, not an error: the run is still sent.
- `--base` runs `testdiff` against that ref. The script finds it in `node_modules/.bin`, then on `PATH`; `--testdiff-bin` points to another one.
- `--screenshots` sends the PNG, JPEG and WebP images of that folder, read after the checks, so a check may create them. Keep the folder outside the repository or ignored by git. Every image in it is sent, also one left from an earlier run, so empty the folder before each run (for example `rm -rf shots && mkdir shots`); otherwise a check that fails before it takes new screenshots sends the old ones.
- `--pr-url` links the pull request.
- The script refuses uncommitted changes and a detached HEAD, and checks its arguments before any check runs.

It prints four lines, the last one the link to the run:

```text
checks: 2 passed, 0 failed
testdiff: 0 findings, 0 allowed
screenshots: 1
http://127.0.0.1:3000/runs/…
```

Exit code 0 means the run was sent, 1 that the board could not be reached or refused it, 2 invalid arguments or repository state. Every error is one line on stderr. The checks can take minutes: an agent that runs the script must allow for that, for example with a long timeout or in the background.

## Proof Board's own run

Proof Board checks itself with the same script, from the checkout you work in, against the board running from `~/Projects/proofboard-board`:

```sh
cd ~/Projects/proofboard
node scripts/submit-run.mjs \
  --url http://127.0.0.1:3000 \
  --repo proofboard \
  --title "What this branch changes" \
  --check "typecheck=npm run typecheck" \
  --check "lint=npm run lint" \
  --check "test=npm test" \
  --check "e2e=npm run test:e2e" \
  --base origin/main
```

`npm run test:e2e` builds this checkout and starts its own server on port 3211, so it does not touch the board on port 3000.

## Development

```sh
npm ci
npx playwright install chromium
npm run typecheck
npm run lint
npm test
npm run test:e2e
```

`npm run test:e2e` builds the app and runs the Playwright suite against the production build, with a temporary data folder.

## Known risks

- The verifier is trusted: the board shows what the script sends.
- Localhost is not a security boundary by itself; the request checks in DESIGN.md section 6 stand in for authentication.
- The data folder has no backup.
