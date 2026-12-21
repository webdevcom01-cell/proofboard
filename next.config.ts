import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every page reads fresh data from SQLite; nothing is cached or prerendered.
  cacheComponents: false,
  // Both keep `next dev` from writing AGENTS.md into the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
