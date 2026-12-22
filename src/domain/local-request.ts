const LOCAL_HOST = String.raw`(?:localhost|127\.0\.0\.1)(?::\d+)?`;

// The whole string must match. Parsing the header as a URL would accept
// "evil.com@localhost", because the part before "@" becomes userinfo.
const LOCAL_HOST_HEADER = new RegExp(`^${LOCAL_HOST}$`, "i");
const LOCAL_ORIGIN_HEADER = new RegExp(`^https?://${LOCAL_HOST}$`, "i");

/**
 * Decides whether a request comes from this machine and, when it carries an
 * `Origin`, from a page of this board (R13).
 * `null` means the header is absent. An absent `Origin` passes, so `curl` and
 * the verifier script work; an absent `Host` does not. A present `Origin` must
 * name the same host and port as `Host`: a page on another local port may send
 * a multipart `POST /api/runs` without a CORS preflight.
 */
export function isLocalRequest(host: string | null, origin: string | null): boolean {
  if (host === null || !LOCAL_HOST_HEADER.test(host)) {
    return false;
  }
  if (origin === null) {
    return true;
  }
  if (!LOCAL_ORIGIN_HEADER.test(origin)) {
    return false;
  }
  // The pattern matched, so everything after "://" is the host and port.
  const originHost = origin.slice(origin.indexOf("://") + 3);
  return originHost.toLowerCase() === host.toLowerCase();
}
