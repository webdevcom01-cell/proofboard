import type { Result } from "@/domain/result";
import { parseRunInput, type RunInput } from "@/domain/run-input";

export type SubmissionErrorCode = "invalid_request" | "invalid_json" | "invalid_run";

export interface SubmissionError {
  readonly code: SubmissionErrorCode;
  readonly message: string;
}

const RUN_PART = "run";
const MULTIPART_MEDIA_TYPE = "multipart/form-data";

function fail(
  code: SubmissionErrorCode,
  message: string,
): { readonly ok: false; readonly error: SubmissionError } {
  return { ok: false, error: { code, message } };
}

function isMultipart(request: Request): boolean {
  const mediaType = request.headers.get("content-type")?.split(";")[0];
  return mediaType?.trim().toLowerCase() === MULTIPART_MEDIA_TYPE;
}

async function readFormData(request: Request): Promise<FormData | undefined> {
  try {
    return await request.formData();
  } catch {
    // The only expected cause is a body that is not valid multipart, which is
    // the client's mistake and has nothing worth logging.
    return undefined;
  }
}

async function readRunText(formData: FormData): Promise<Result<string, SubmissionError>> {
  if ([...formData.keys()].some((name) => name !== RUN_PART)) {
    return fail("invalid_request", 'Send only the "run" part; no other part is accepted.');
  }
  const [runPart, ...repeated] = formData.getAll(RUN_PART);
  if (runPart === undefined || repeated.length > 0) {
    return fail("invalid_request", 'Send exactly one "run" part.');
  }
  return { ok: true, value: typeof runPart === "string" ? runPart : await runPart.text() };
}

/** Reads the request of `POST /api/runs` into a validated `RunInput`. */
export async function readSubmission(request: Request): Promise<Result<RunInput, SubmissionError>> {
  // Checked first: `formData()` would also parse a URL-encoded body.
  if (!isMultipart(request)) {
    return fail("invalid_request", `Send the request as ${MULTIPART_MEDIA_TYPE}.`);
  }
  const formData = await readFormData(request);
  if (formData === undefined) {
    return fail("invalid_request", `The body is not valid ${MULTIPART_MEDIA_TYPE}.`);
  }
  const runText = await readRunText(formData);
  if (!runText.ok) {
    return runText;
  }
  let runJson: unknown;
  try {
    runJson = JSON.parse(runText.value);
  } catch {
    return fail("invalid_json", 'The "run" part must be valid JSON.');
  }
  const run = parseRunInput(runJson);
  return run.ok ? run : fail("invalid_run", run.error);
}
