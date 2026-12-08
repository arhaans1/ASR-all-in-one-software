import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { clientDomainRewrites } from "./src/lib/edge-routes";

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: ["@asr/core", "@asr/db"],
  // Docs' PDF export (@asr/core doc-export): pdfkit reads its own files at run time, so it isn't bundled.
  serverExternalPackages: ["pdfmake", "pdfkit"],
  poweredByHeader: false,
  // Clients' domains: page visits go to the edge-cached /cdn/site/<host>/<slug> without the proxy (src/lib/edge-routes.ts).
  async rewrites() {
    return { beforeFiles: clientDomainRewrites(process.env), afterFiles: [], fallback: [] };
  },
  experimental: {
    // Logo (1 MB) and conversation attachment (10 MB) uploads go through server actions.
    serverActions: { bodySizeLimit: "11mb" },
    // Client router cache: a page visited in the last 30 s opens instantly when you click back to it.
    // Saving anything still refreshes it (server actions revalidate), so data you change is never stale.
    staleTimes: { dynamic: 30, static: 180 },
  },
};

// Sentry: uploads source maps (readable production stack traces) when SENTRY_AUTH_TOKEN is set at
// build time, then removes them from the deployment. Without the token the build works as before.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  widenClientFileUpload: true,
  telemetry: false,
  // No tunnel: the browser sends straight to Sentry (a tunnel would route every event through our functions).
  tunnelRoute: false,
});
