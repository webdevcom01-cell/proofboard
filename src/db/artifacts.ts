import type { DatabaseConnection } from "./connection";

export interface StoredArtifact {
  readonly id: string;
  readonly runId: string;
  /** Not narrowed: the column holds any text, so the caller checks it. */
  readonly mimeType: string;
  readonly sizeBytes: number;
  /** Lowercase hexadecimal. */
  readonly sha256: string;
}

/** The artifact with exactly this id, or `undefined`. */
export function findArtifact(database: DatabaseConnection, id: string): StoredArtifact | undefined {
  return database
    .prepare<[string], StoredArtifact>(
      `SELECT id, run_id AS runId, mime_type AS mimeType, size_bytes AS sizeBytes, sha256
       FROM artifacts WHERE id = ?`,
    )
    .get(id);
}
