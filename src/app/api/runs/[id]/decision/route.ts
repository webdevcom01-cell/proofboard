import { hasMediaType } from "@/app/api/media-type";
import { getDatabase } from "@/db/connection";
import { findDecisionEvidence, saveDecision } from "@/db/decisions";
import { parseDecisionInput } from "@/domain/decision-input";
import { isNoteRequired } from "@/domain/note-rule";

type DecisionErrorCode = "invalid_request" | "invalid_json" | "invalid_decision";

const JSON_MEDIA_TYPE = "application/json";
const NOTE_REQUIRED =
  "note: is required for needs-fix, and to approve a run with a failed check, a testdiff finding or an unreadable testdiff report";

function badRequest(code: DecisionErrorCode, message: string): Response {
  return Response.json({ error: { code, message } }, { status: 400 });
}

function parseJson(text: string): { readonly value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    // A page on another local port may send text/plain without a preflight.
    // proxy.ts already refuses its Origin; this is a second guard: for
    // application/json the browser asks first, gets no CORS answer, and never
    // sends the request.
    if (!hasMediaType(request, JSON_MEDIA_TYPE)) {
      return badRequest("invalid_request", `Send the request as ${JSON_MEDIA_TYPE}.`);
    }
    const body = parseJson(await request.text());
    if (body === undefined) {
      return badRequest("invalid_json", "The body must be valid JSON.");
    }
    const input = parseDecisionInput(body.value);
    if (!input.ok) {
      return badRequest("invalid_decision", input.error);
    }
    const { id } = await params;
    const database = getDatabase();
    // The id from the request is only a SQL parameter.
    const evidence = findDecisionEvidence(database, id);
    if (evidence === undefined) {
      return Response.json({ error: { code: "not_found" } }, { status: 404 });
    }
    const { status, note } = input.value;
    if (note === undefined && isNoteRequired(status, evidence)) {
      return badRequest("invalid_decision", NOTE_REQUIRED);
    }
    saveDecision(database, id, {
      status,
      ...(note !== undefined && { note }),
      decidedAt: new Date().toISOString(),
    });
    return Response.json({ id, status }, { status: 200 });
  } catch (err) {
    // The details stay in the server log; the body carries only the code.
    console.error("POST /api/runs/[id]/decision failed", err);
    return Response.json({ error: { code: "internal" } }, { status: 500 });
  }
}
