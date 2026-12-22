import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every page reads fresh data from SQLite; nothing is cached or prerendered.
  cacheComponents: false,
  // Both keep `next dev` from writing AGENTS.md into the repository.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    // The default of 10 MB would cut a valid submission: 20 screenshots of
    // 10 MiB each plus a run of about 21 MB (50 checks with a full
    // `outputTail`, where JSON escapes a control character as 6 bytes, and a
    // 1 MB testdiff report) come to about 231 MB.
    proxyClientMaxBodySize: "256mb",
  },
  // No page may be shown in a frame of another site, so a hidden frame cannot
  // trick a click on a decision button. X-Frame-Options and not a
  // Content-Security-Policy frame-ancestors: a CSP set here replaces the
  // artifact route's own `default-src 'none'; sandbox` (measured on Next.js 16.5.3).
  headers() {
    return [{ source: "/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }] }];
  },
};

export default nextConfig;
