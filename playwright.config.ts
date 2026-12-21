import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const PORT = 3211;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const E2E_DATA_DIRECTORY_VARIABLE = "PROOFBOARD_E2E_DATA_DIR";

/**
 * Playwright loads this file again in each worker. Only the first load creates
 * the directory, and that process removes it when it exits, which also covers
 * `--list` and a busy port. A worker inherits the variable and must leave the
 * directory alone.
 */
function ensureDataDirectory(): string {
  const inherited = process.env[E2E_DATA_DIRECTORY_VARIABLE];
  if (inherited !== undefined) {
    return inherited;
  }
  const created = mkdtempSync(path.join(tmpdir(), "proofboard-e2e-"));
  process.env[E2E_DATA_DIRECTORY_VARIABLE] = created;
  process.once("exit", () => rmSync(created, { recursive: true, force: true }));
  return created;
}

const dataDirectory = ensureDataDirectory();

export default defineConfig({
  testDir: "./e2e",
  // The tests share one database, so they run one after another.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: { baseURL: BASE_URL },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // The production build; `npm run test:e2e` builds it first.
    command: `npm run start -- -p ${PORT}`,
    url: BASE_URL,
    reuseExistingServer: false,
    env: { PROOFBOARD_DATA_DIR: dataDirectory },
  },
});
