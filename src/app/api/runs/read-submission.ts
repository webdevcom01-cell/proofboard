import type { Result } from "@/domain/result";
import { parseRunInput, type RunInput } from "@/domain/run-input";
import {
  checkScreenshotFiles,
  type ImageType,
  MAX_SCREENSHOTS,
  parseScreenshotContent,
} from "@/domain/screenshots";

export type SubmissionErrorCode =
  "invalid_request" | "invalid_json" | "invalid_run" | "invalid_screenshot";

export interface SubmissionError {
  readonly code: SubmissionErrorCode;
  readonly message: string;
}

export interface Screenshot {
  /** As sent, for display only. */
  readonly name: string;
  /** Detected from the content, never from the declared type or the name (R8). */
  readonly mimeType: ImageType;
  readonly bytes: Uint8Array;
}

export interface Submission {
  readonly run: RunInput;
  /** In submission order. */
  readonly screenshots: readonly Screenshot[];
}

const RUN_PART = "run";
const SCREENSHOT_PART = "screenshot";
const ACCEPTED_PARTS: ReadonlySet<string> = new Set([RUN_PART, SCREENSHOT_PART]);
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
  if ([...formData.keys()].some((name) => !ACCEPTED_PARTS.has(name))) {
    return fail(
      "invalid_request",
      `Send one "run" part and at most ${MAX_SCREENSHOTS} "screenshot" parts; no other part is accepted.`,
    );
  }
  const [runPart, ...repeated] = formData.getAll(RUN_PART);
  if (runPart === undefined || repeated.length > 0) {
    return fail("invalid_request", 'Send exactly one "run" part.');
  }
  return { ok: true, value: typeof runPart === "string" ? runPart : await runPart.text() };
}

/**
 * The number, names and sizes are checked before any content is read; the type
 * comes from the content alone.
 */
async function readScreenshots(
  formData: FormData,
): Promise<Result<readonly Screenshot[], SubmissionError>> {
  const files: File[] = [];
  for (const [index, part] of formData.getAll(SCREENSHOT_PART).entries()) {
    if (typeof part === "string") {
      return fail("invalid_screenshot", `screenshot[${index}]: must be a file, not a text field`);
    }
    files.push(part);
  }
  const checked = checkScreenshotFiles(files);
  if (!checked.ok) {
    return fail("invalid_screenshot", checked.error);
  }
  const screenshots: Screenshot[] = [];
  for (const [index, file] of files.entries()) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mimeType = parseScreenshotContent(bytes, index);
    if (!mimeType.ok) {
      return fail("invalid_screenshot", mimeType.error);
    }
    screenshots.push({ name: file.name, mimeType: mimeType.value, bytes });
  }
  return { ok: true, value: screenshots };
}

/**
 * Reads the request of `POST /api/runs`: the run first, then the screenshots.
 * Nothing is written here.
 */
export async function readSubmission(
  request: Request,
): Promise<Result<Submission, SubmissionError>> {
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
  if (!run.ok) {
    return fail("invalid_run", run.error);
  }
  const screenshots = await readScreenshots(formData);
  if (!screenshots.ok) {
    return screenshots;
  }
  return { ok: true, value: { run: run.value, screenshots: screenshots.value } };
}
