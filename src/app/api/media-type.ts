/**
 * Whether the request's `Content-Type` is `expected`, ignoring case and
 * parameters such as `charset` or `boundary`.
 */
export function hasMediaType(request: Request, expected: string): boolean {
  const mediaType = request.headers.get("content-type")?.split(";")[0];
  return mediaType?.trim().toLowerCase() === expected;
}
