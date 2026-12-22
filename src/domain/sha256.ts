// A file of its own: a client component that imports another domain file must
// not pull in node:crypto.
import { createHash } from "node:crypto";

/** The SHA-256 of the bytes as lowercase hexadecimal, as stored in `artifacts.sha256`. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
