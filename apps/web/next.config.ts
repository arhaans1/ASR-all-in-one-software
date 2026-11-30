import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: ["@asr/core", "@asr/db"],
  poweredByHeader: false,
};

export default nextConfig;
