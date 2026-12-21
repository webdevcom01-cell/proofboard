import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every page reads fresh data from SQLite; nothing is cached or prerendered.
  cacheComponents: false,
};

export default nextConfig;
