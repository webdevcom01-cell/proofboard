import type { Result } from "./result";

export const MAX_SCREENSHOTS = 20;
/** 10 MiB. */
export const MAX_SCREENSHOT_BYTES = 10485760;
const MAX_NAME_LENGTH = 255;

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export type ImageType = (typeof IMAGE_TYPES)[number];

/** A stored `mime_type` is a plain string; only these three may be served. */
export function isImageType(value: string): value is ImageType {
  return (IMAGE_TYPES as readonly string[]).includes(value);
}

/** What is known about a screenshot part before its content is read. */
export interface ScreenshotFile {
  readonly name: string;
  readonly size: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];
const WEBP_OFFSET = 8;

function hasBytes(bytes: Uint8Array, expected: readonly number[], offset = 0): boolean {
  return (
    bytes.length >= offset + expected.length &&
    expected.every((byte, index) => bytes[offset + index] === byte)
  );
}

/**
 * R8: the type comes from the first bytes, never from the declared type or the
 * name. Only the signature is checked, so a damaged image can pass.
 */
export function detectImageType(bytes: Uint8Array): ImageType | undefined {
  if (hasBytes(bytes, PNG_SIGNATURE)) {
    return "image/png";
  }
  if (hasBytes(bytes, JPEG_SIGNATURE)) {
    return "image/jpeg";
  }
  if (hasBytes(bytes, RIFF) && hasBytes(bytes, WEBP, WEBP_OFFSET)) {
    return "image/webp";
  }
  return undefined;
}

/** The number, names and sizes of the screenshots, checked before any content is read. */
export function checkScreenshotFiles(files: readonly ScreenshotFile[]): Result<void, string> {
  if (files.length > MAX_SCREENSHOTS) {
    return {
      ok: false,
      error: `screenshot: send at most ${MAX_SCREENSHOTS} files, got ${files.length}`,
    };
  }
  for (const [index, file] of files.entries()) {
    const path = `screenshot[${index}]`;
    if (file.name.trim() === "") {
      return { ok: false, error: `${path}: the file name must not be blank` };
    }
    if (file.name.length > MAX_NAME_LENGTH) {
      return {
        ok: false,
        error: `${path}: the file name must be at most ${MAX_NAME_LENGTH} characters, got ${file.name.length}`,
      };
    }
    if (file.size > MAX_SCREENSHOT_BYTES) {
      return {
        ok: false,
        error: `${path}: must be at most ${MAX_SCREENSHOT_BYTES} bytes, got ${file.size}`,
      };
    }
  }
  return { ok: true, value: undefined };
}

/** The detected type of the screenshot at `index`, or the error that names it. */
export function parseScreenshotContent(
  bytes: Uint8Array,
  index: number,
): Result<ImageType, string> {
  const type = detectImageType(bytes);
  return type === undefined
    ? { ok: false, error: `screenshot[${index}]: must be a PNG, JPEG or WebP image` }
    : { ok: true, value: type };
}
