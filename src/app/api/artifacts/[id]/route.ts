import { findArtifact } from "@/db/artifacts";
import { getDatabase } from "@/db/connection";
import { isImageType } from "@/domain/screenshots";
import { sha256Hex } from "@/domain/sha256";
import { getDataDirectory, readArtifactFile } from "@/storage/artifacts";

// Content-Length is not set: Next.js drops it from a route handler's response
// and answers with chunked encoding.
const SECURITY_HEADERS = {
  // The browser must not guess another type from the bytes.
  "X-Content-Type-Options": "nosniff",
  // Opened directly, the response runs no script and loads nothing.
  "Content-Security-Policy": "default-src 'none'; sandbox",
  // Another site cannot embed the image.
  "Cross-Origin-Resource-Policy": "same-origin",
  // Evidence of a run is not kept in any cache.
  "Cache-Control": "private, no-store",
};

function internalError(reason: unknown): Response {
  // The details stay in the server log; the body carries only the code.
  console.error("GET /api/artifacts/[id] failed", reason);
  return Response.json({ error: { code: "internal" } }, { status: 500 });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await params;
    // The id from the request is only a SQL parameter; the path is built from the row.
    const artifact = findArtifact(getDatabase(), id);
    if (artifact === undefined) {
      return Response.json({ error: { code: "not_found" } }, { status: 404 });
    }
    if (!isImageType(artifact.mimeType)) {
      return internalError(
        new Error(`Artifact ${artifact.id} has the unknown mime_type ${artifact.mimeType}.`),
      );
    }
    const bytes = readArtifactFile(
      getDataDirectory(),
      artifact.runId,
      artifact.id,
      artifact.mimeType,
    );
    if (bytes.byteLength !== artifact.sizeBytes) {
      return internalError(
        new Error(
          `Artifact ${artifact.id} has ${bytes.byteLength} bytes on disk, but ${artifact.sizeBytes} are stored.`,
        ),
      );
    }
    // A changed byte keeps the size, so only the hash shows it.
    if (sha256Hex(bytes) !== artifact.sha256) {
      return internalError(new Error(`Artifact ${artifact.id} does not match its stored SHA-256.`));
    }
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { ...SECURITY_HEADERS, "Content-Type": artifact.mimeType },
    });
  } catch (err) {
    return internalError(err);
  }
}
