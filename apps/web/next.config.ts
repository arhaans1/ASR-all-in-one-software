import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: ["@asr/core", "@asr/db"],
  poweredByHeader: false,
  experimental: {
    // Logo uploads go through a server action (logos are capped at 1 MB).
    serverActions: { bodySizeLimit: "2mb" },
  },
};

export default nextConfig;
