import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { E2E_DATA_DIRECTORY_VARIABLE } from "./e2e/data-directory";

const PORT = 3211;
const BASE_URL = `http://127.0.0.1:${PORT}`;

// Playwright loads this file again in each worker. Only the first load creates
// the directory; the workers inherit the variable, so the run has exactly one,
// which `globalTeardown` removes.
process.env[E2E_DATA_DIRECTORY_VARIABLE] ??= mkdtempSync(path.join(tmpdir(), "proofboard-e2e-"));
const dataDirectory = process.env[E2E_DATA_DIRECTORY_VARIABLE];

export default defineConfig({
  testDir: "./e2e",
  globalTeardown: "./e2e/global-teardown.ts",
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
