import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every page reads fresh data from SQLite; nothing is cached or prerendered.
  cacheComponents: false,
  // Both keep `next dev` from writing AGENTS.md into the repository.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    // The default of 10 MB would cut a valid run: 50 checks with a full
    // `outputTail` can reach about 20 MB, because JSON escapes a control
    // character as 6 bytes.
    proxyClientMaxBodySize: "32mb",
  },
};

export default nextConfig;
