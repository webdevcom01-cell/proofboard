import { getDatabase } from "@/db/connection";
import { insertRun } from "@/db/runs";
import { ingestRun } from "./ingest";
import { readSubmission } from "./read-submission";

export async function POST(request: Request): Promise<Response> {
  try {
    const submission = await readSubmission(request);
    if (!submission.ok) {
      return Response.json({ error: submission.error }, { status: 400 });
    }
    const { id } = ingestRun(submission.value, (run) => insertRun(getDatabase(), run));
    return Response.json({ id, url: `/runs/${id}` }, { status: 201 });
  } catch (err) {
    // The details stay in the server log; the body carries only the code.
    console.error("POST /api/runs failed", err);
    return Response.json({ error: { code: "internal" } }, { status: 500 });
  }
}
