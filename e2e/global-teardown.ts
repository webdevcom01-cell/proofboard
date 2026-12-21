import { rmSync } from "node:fs";
import { E2E_DATA_DIRECTORY_VARIABLE } from "./data-directory";

export default function globalTeardown(): void {
  const dataDirectory = process.env[E2E_DATA_DIRECTORY_VARIABLE];
  if (dataDirectory !== undefined) {
    rmSync(dataDirectory, { recursive: true, force: true });
  }
}
