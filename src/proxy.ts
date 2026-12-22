import { isLocalRequest } from "@/domain/local-request";
import { isDecodablePath } from "@/domain/request-path";

// No `config` and no `matcher`, on purpose: without a matcher Next.js runs the
// proxy on every request, including `_next/static`, `_next/image` and
// `public/`, so nothing is reachable from another machine or site (R13).

// For the host, the raw headers are read, not `X-Forwarded-Host` or the host
// of the request URL, because those can be set or derived independently of
// what the client actually sent.
export function proxy(request: Request): Response | undefined {
  const host = request.headers.get("host");
  const origin = request.headers.get("origin");
  if (!isLocalRequest(host, origin)) {
    return Response.json({ error: { code: "forbidden" } }, { status: 403 });
  }
  // After the access check, so a foreign request gets 403 whatever its path.
  if (!isDecodablePath(new URL(request.url).pathname)) {
    return Response.json({ error: { code: "not_found" } }, { status: 404 });
  }
  return undefined;
}
