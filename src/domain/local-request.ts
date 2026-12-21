const LOCAL_HOST = String.raw`(?:localhost|127\.0\.0\.1)(?::\d+)?`;

// The whole string must match. Parsing the header as a URL would accept
// "evil.com@localhost", because the part before "@" becomes userinfo.
const LOCAL_HOST_HEADER = new RegExp(`^${LOCAL_HOST}$`, "i");
const LOCAL_ORIGIN_HEADER = new RegExp(`^https?://${LOCAL_HOST}$`, "i");

/**
 * Decides whether a request comes from this machine (R13).
 * `null` means the header is absent. An absent `Origin` passes, so `curl` and
 * the verifier script work; an absent `Host` does not.
 */
export function isLocalRequest(host: string | null, origin: string | null): boolean {
  if (host === null || !LOCAL_HOST_HEADER.test(host)) {
    return false;
  }
  return origin === null || LOCAL_ORIGIN_HEADER.test(origin);
}
