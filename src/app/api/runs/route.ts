import { getDatabase } from "@/db/connection";
import { insertRun } from "@/db/runs";
import { getDataDirectory, removeRunArtifacts, writeRunArtifacts } from "@/storage/artifacts";
import { ingestRun } from "./ingest";
import { readSubmission } from "./read-submission";

export async function POST(request: Request): Promise<Response> {
  try {
    const submission = await readSubmission(request);
    if (!submission.ok) {
      return Response.json({ error: submission.error }, { status: 400 });
    }
    // Opened before any file is written, so a missing or broken data
    // directory fails without leaving files behind.
    const database = getDatabase();
    const dataDirectory = getDataDirectory();
    const { id } = ingestRun(submission.value, {
      writeArtifacts: (runId, artifacts) => writeRunArtifacts(dataDirectory, runId, artifacts),
      removeArtifacts: (runId) => removeRunArtifacts(dataDirectory, runId),
      insertRun: (run) => insertRun(database, run),
    });
    return Response.json({ id, url: `/runs/${id}` }, { status: 201 });
  } catch (err) {
    // The details stay in the server log; the body carries only the code.
    console.error("POST /api/runs failed", err);
    return Response.json({ error: { code: "internal" } }, { status: 500 });
  }
}
