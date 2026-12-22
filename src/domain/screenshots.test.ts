import { describe, expect, it } from "vitest";
import {
  checkScreenshotFiles,
  detectImageType,
  isImageType,
  parseScreenshotContent,
  type ScreenshotFile,
} from "./screenshots";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];
const SIZE = [0x10, 0x00, 0x00, 0x00];

function bytes(...values: readonly number[]): Uint8Array {
  return new Uint8Array(values);
}

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function files(count: number, file: Partial<ScreenshotFile> = {}): ScreenshotFile[] {
  return Array.from({ length: count }, () => ({ name: "shot.png", size: 1, ...file }));
}

describe("detectImageType", () => {
  it.each([
    ["PNG", bytes(...PNG), "image/png"],
    ["PNG with content", bytes(...PNG, 0, 0, 0, 13), "image/png"],
    ["JPEG", bytes(...JPEG), "image/jpeg"],
    ["JPEG with content", bytes(...JPEG, 0xe0, 0, 0x10), "image/jpeg"],
    ["WebP", bytes(...RIFF, ...SIZE, ...WEBP), "image/webp"],
    ["WebP with content", bytes(...RIFF, ...SIZE, ...WEBP, ...text("VP8 ")), "image/webp"],
  ])("detects %s", (_case, input, expected) => {
    expect(detectImageType(input)).toBe(expected);
  });

  it.each([
    ["empty input", bytes()],
    ["a PNG signature one byte short", bytes(...PNG.slice(0, -1))],
    ["a JPEG signature one byte short", bytes(...JPEG.slice(0, -1))],
    ["a WebP signature one byte short", bytes(...RIFF, ...SIZE, ...WEBP.slice(0, -1))],
    ["RIFF without WEBP", bytes(...RIFF, ...SIZE, ...text("WAVE"))],
    ["RIFF alone", bytes(...RIFF)],
    ["WEBP without RIFF", bytes(...text("RIFX"), ...SIZE, ...WEBP)],
    ["a PNG signature with one byte changed", bytes(...PNG.slice(0, -1), 0x0b)],
    ["a PNG signature after the first byte", bytes(0, ...PNG)],
    ["HTML", text("<!doctype html><html></html>")],
    ["GIF", text("GIF89a")],
  ])("finds no image in %s", (_case, input) => {
    expect(detectImageType(input)).toBeUndefined();
  });
});

describe("parseScreenshotContent", () => {
  it("returns the detected type", () => {
    expect(parseScreenshotContent(bytes(...JPEG), 0)).toEqual({ ok: true, value: "image/jpeg" });
  });

  it("names the file by position", () => {
    expect(parseScreenshotContent(text("<html>"), 2)).toEqual({
      ok: false,
      error: "screenshot[2]: must be a PNG, JPEG or WebP image",
    });
  });
});

describe("checkScreenshotFiles", () => {
  it.each([0, 1, 20])("accepts %i files", (count) => {
    expect(checkScreenshotFiles(files(count))).toEqual({ ok: true, value: undefined });
  });

  it("rejects 21 files", () => {
    expect(checkScreenshotFiles(files(21))).toEqual({
      ok: false,
      error: "screenshot: send at most 20 files, got 21",
    });
  });

  it("accepts a file of 10485760 bytes and an empty file", () => {
    expect(checkScreenshotFiles(files(1, { size: 10485760 }))).toMatchObject({ ok: true });
    expect(checkScreenshotFiles(files(1, { size: 0 }))).toMatchObject({ ok: true });
  });

  it("rejects a file of 10485761 bytes", () => {
    expect(checkScreenshotFiles([...files(1), ...files(1, { size: 10485761 })])).toEqual({
      ok: false,
      error: "screenshot[1]: must be at most 10485760 bytes, got 10485761",
    });
  });

  it("accepts a name of 255 characters, kept as sent", () => {
    expect(checkScreenshotFiles(files(1, { name: "n".repeat(255) }))).toMatchObject({ ok: true });
    expect(checkScreenshotFiles(files(1, { name: " ../a b.png " }))).toMatchObject({ ok: true });
  });

  it("rejects a name of 256 characters", () => {
    expect(checkScreenshotFiles(files(1, { name: "n".repeat(256) }))).toEqual({
      ok: false,
      error: "screenshot[0]: the file name must be at most 255 characters, got 256",
    });
  });

  it.each(["", " ", "\t\n"])("rejects the blank name %j", (name) => {
    expect(checkScreenshotFiles([...files(2), ...files(1, { name })])).toEqual({
      ok: false,
      error: "screenshot[2]: the file name must not be blank",
    });
  });
});

describe("isImageType", () => {
  it.each(["image/png", "image/jpeg", "image/webp"])("accepts %j", (value) => {
    expect(isImageType(value)).toBe(true);
  });

  it.each(["", "text/html", "image/svg+xml", "image/gif", "IMAGE/PNG", "image/png "])(
    "rejects %j",
    (value) => {
      expect(isImageType(value)).toBe(false);
    },
  );
});
