import { isLocalRequest } from "@/domain/local-request";

// No `config` and no `matcher`, on purpose: without a matcher Next.js runs the
// proxy on every request, including `_next/static`, `_next/image` and
// `public/`, so nothing is reachable from another machine or site (R13).

// The raw headers are read, not `X-Forwarded-Host` or the request URL, because
// those can be set or derived independently of what the client actually sent.
export function proxy(request: Request): Response | undefined {
  const host = request.headers.get("host");
  const origin = request.headers.get("origin");
  if (isLocalRequest(host, origin)) {
    return undefined;
  }
  return Response.json({ error: { code: "forbidden" } }, { status: 403 });
}
