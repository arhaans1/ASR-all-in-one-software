import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

/*
 * Clients' own domains without the proxy (docs/FUNNELS.md "Speed (edge cache)"). Kept in this file because next.config
 * may not import the app's own (ES module) files: on Vercel's runtime, as in the e2e run, require() of an ES module fails.
 *
 * A visit to a client domain's home page (/) or a page address (/<slug>) is rewritten by the CDN's routing itself (the
 * rules below, compiled into the deployment) to /cdn/site/<host>/<slug>, an edge-cached response: after the first visit
 * no function runs and the database isn't asked, however long the page sat idle. The proxy (src/proxy.ts) skips exactly
 * these visits (its matcher, kept in step by test/edge-routes.test.ts) and still handles everything else on a client
 * domain: other paths (robots.txt, /f/…, /pay/…), a running split test (the `_asr_ab` cookie), thank-you pages after
 * paying (?asr_ty), paid video watch links (?v) and watch passes (the asr_vw cookie), React navigations and server
 * actions, and signed-in people (agencies' own app domains).
 */

/**
 * Top-level paths of the app itself (app/ folders): never a client page here, so agencies' own app domains keep working.
 * A client page with one of these addresses still opens on its domain, through the proxy.
 */
export const RESERVED_PATHS = [
  "account",
  "admin",
  "agency",
  "api",
  "auth",
  "billing-details",
  "book",
  "cdn",
  "certificate",
  "chat",
  "credit-note",
  "data-deletion",
  "doc",
  "f",
  "fe",
  "invite",
  "invoice",
  "l",
  "learn",
  "login",
  "oauth",
  "p",
  "pay",
  "preview",
  "privacy",
  "prospect",
  "rate",
  "review",
  "reviews",
  "s",
  "site",
  "site-files",
  "site-icon",
  "support",
  "templates",
  "terms",
  "u",
  "w",
  "workspaces",
] as const;

/** Set by a page with a running split test (src/lib/edge-routes.ts AB_COOKIE, kept equal by test/edge-routes.test.ts). */
export const AB_COOKIE = "_asr_ab";
/** The member portal's session cookie (src/lib/edge-routes.ts LEARN_COOKIE): signed-in members on a portal domain. */
export const LEARN_COOKIE = "asr_learn";
/** A paid video's watch pass and after-payment reference (paid-vsl.ts VSL_PASS_COOKIE / VSL_THANK_YOU_COOKIE, test/edge-routes.test.ts). */
export const VSL_PASS_COOKIE = "asr_vw";
export const VSL_THANK_YOU_COOKIE = "asr_vty";

/** Signed-in people (Supabase's session cookie, sb-<project>-auth-token[.n]) always go through the proxy. */
export const SESSION_COOKIE_PATTERN = ".*sb-[^=;]*-auth-token.*";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The isolated pages host (src/lib/pages-origin.ts, PUBLIC_PAGES_ORIGIN), or "". */
function pagesHostname(env: Record<string, string | undefined>): string {
  return (env.PUBLIC_PAGES_ORIGIN || env.NEXT_PUBLIC_PAGES_ORIGIN || "").trim().replace(/^https?:\/\//, "").replace(/[/:].*$/, "").toLowerCase();
}

/** Hosts that are never a client's domain, as one anchored pattern: localhost, *.vercel.app, APP_URL's host, APP_HOSTNAMES and the pages host. */
export function appHostPattern(env: Record<string, string | undefined> = process.env): string {
  const main = (env.APP_URL ?? "").replace(/^https?:\/\//, "").replace(/[/:].*$/, "").toLowerCase();
  const configured = (env.APP_HOSTNAMES ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  const hosts = [...new Set([main, pagesHostname(env), ...configured].filter((h) => /^[a-z0-9.-]+$/.test(h)))].map(escape);
  return `(?:localhost|127\\.0\\.0\\.1|[a-z0-9.-]+\\.vercel\\.app${hosts.map((h) => `|${h}`).join("")})(?::\\d+)?`;
}

type Has = { type: "header" | "cookie" | "query" | "host"; key?: string; value?: string };
type Rewrite = { source: string; destination: string; has?: Has[]; missing?: Has[] };

/** Visits that need the proxy even at a page address (the proxy's matcher has the same list). */
const NEEDS_PROXY: Has[] = [
  { type: "cookie", key: AB_COOKIE },
  { type: "cookie", key: LEARN_COOKIE },
  { type: "query", key: "asr_ty" },
  { type: "query", key: "v" },
  // A paid video's watch pass and its after-payment reference (packages/core/src/paid-vsl.ts): rendered for that buyer.
  { type: "cookie", key: VSL_PASS_COOKIE },
  { type: "cookie", key: VSL_THANK_YOU_COOKIE },
  { type: "header", key: "rsc" },
  { type: "header", key: "next-router-prefetch" },
  { type: "header", key: "next-action" },
  { type: "header", key: "cookie", value: SESSION_COOKIE_PATTERN },
];

const HOST_VALUE = "(?<host>[a-z0-9][a-z0-9.-]{0,252})(?::\\d+)?";
const SLUG_SOURCE = `/:slug((?!(?:${RESERVED_PATHS.join("|")})$)[a-z0-9-]{1,64})`;

/**
 * The CDN's rewrites for clients' domains (next.config `rewrites().beforeFiles`). The host comes from x-forwarded-host
 * when the request has one (the platform sets it; local tests send it), else from Host.
 */
export function clientDomainRewrites(env: Record<string, string | undefined> = process.env): Rewrite[] {
  const app = appHostPattern(env);
  const out: Rewrite[] = [];
  for (const [source, slug] of [["/", "_"], [SLUG_SOURCE, ":slug"]] as const) {
    out.push({
      source,
      destination: `/cdn/site/:host/${slug}`,
      has: [{ type: "header", key: "x-forwarded-host", value: HOST_VALUE }],
      missing: [{ type: "header", key: "x-forwarded-host", value: app }, ...NEEDS_PROXY],
    });
    out.push({
      source,
      destination: `/cdn/site/:host/${slug}`,
      has: [{ type: "host", value: HOST_VALUE }],
      missing: [{ type: "header", key: "x-forwarded-host" }, { type: "host", value: app }, ...NEEDS_PROXY],
    });
  }
  return out;
}

/** The app's sections with something for the pages host (src/lib/pages-host.ts); every other section is blocked there. */
const PAGES_HOST_SECTIONS = ["api", "book", "cdn", "chat", "f", "p", "pay", "preview", "site"];

/**
 * The isolated pages host answers 404 to addresses the proxy's matcher leaves out ("/", "/<slug>", and image-like paths
 * inside the app's sections), as the proxy does for the rest (docs/FUNNELS.md "The pages host").
 */
export function pagesHostRewrites(env: Record<string, string | undefined> = process.env): Rewrite[] {
  const host = pagesHostname(env);
  // Never the app itself, however the setting is filled in (lib/pages-origin.ts refuses it too).
  if (!/^[a-z0-9.-]+$/.test(host) || new RegExp(`^${appHostPattern({ ...env, PUBLIC_PAGES_ORIGIN: "", NEXT_PUBLIC_PAGES_ORIGIN: "" })}$`).test(host)) return [];
  const value = `${escape(host)}(?::\\d+)?`;
  const sections = RESERVED_PATHS.filter((s) => !PAGES_HOST_SECTIONS.includes(s)).join("|");
  return ["/", SLUG_SOURCE, `/:section(${sections})/:rest*`].flatMap((source) => [
    { source, destination: "/api/page-frame/blocked", has: [{ type: "header" as const, key: "x-forwarded-host", value }] },
    { source, destination: "/api/page-frame/blocked", has: [{ type: "host" as const, value }], missing: [{ type: "header" as const, key: "x-forwarded-host" }] },
  ]);
}

/**
 * Stored WebP copies of Library images (packages/core/src/image-variants.ts, docs/FUNNELS.md "Speed"), on every domain
 * the app serves: `/_img/media/<path>.w<width>.webp` goes to /cdn/img/<path>, which passes the media bucket's public file
 * through without storage's cookie, so the CDN keeps it for a year (a straight rewrite to storage is never cached: its
 * CDN sets a cookie on every answer). Only copies match (not originals or videos), so this is no general path into storage.
 */
export function imageVariantRewrites(): Rewrite[] {
  return [{ source: "/_img/media/:path([A-Za-z0-9][A-Za-z0-9_.-]*(?:/[A-Za-z0-9][A-Za-z0-9_.-]*)*\\.w\\d{2,4}\\.webp)", destination: "/cdn/img/:path" }];
}

/**
 * Google font files for pages' self-hosted fonts (packages/core/src/html-fonts.ts `fontProxyPath`), on every domain the
 * app serves: `/_font/l/<kit>/<skey>/<v>` (a subset kit) and `/_font/s/<family>/<v>/<file>.woff2`, fetched from
 * fonts.gstatic.com and kept by the CDN without running a function. Each file has its own path (no query string).
 */
export function fontRewrites(): Rewrite[] {
  return [
    { source: "/_font/l/:kit([A-Za-z0-9_-]+)/:skey([a-f0-9]+)/:v(v\\d{1,4})", destination: "https://fonts.gstatic.com/l/font?kit=:kit&skey=:skey&v=:v" },
    { source: "/_font/s/:family([a-z0-9]+)/:v(v\\d{1,4})/:file([A-Za-z0-9_-]+\\.woff2)", destination: "https://fonts.gstatic.com/s/:family/:v/:file" },
  ];
}

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: ["@asr/core", "@asr/db"],
  // Docs' PDF export (@asr/core doc-export): pdfkit reads its own files at run time, so it isn't bundled.
  // @sentry/nextjs is loaded from node_modules once per server instead of a bundled copy in each server layer
  // (instrumentation, the proxy, pages): about 0.2 s less on a cold start. Sentry's config supports this (it injects its
  // build values as globals for a server SDK Next doesn't compile).
  serverExternalPackages: ["pdfmake", "pdfkit", "@sentry/nextjs"],
  poweredByHeader: false,
  // The pages host for the browser too (lib/pages-origin.ts), so one setting, PUBLIC_PAGES_ORIGIN, is enough.
  env: { NEXT_PUBLIC_PAGES_ORIGIN: process.env.PUBLIC_PAGES_ORIGIN || process.env.NEXT_PUBLIC_PAGES_ORIGIN || "" },
  // Clients' domains: page visits go to the edge-cached /cdn/site/<host>/<slug> without the proxy (clientDomainRewrites above).
  // The light form's script and phone data (scripts/build-form-lite.mjs): their names carry a hash of their content.
  async headers() {
    return [
      { source: "/_asr/:path*", headers: [{ key: "cache-control", value: "public, max-age=31536000, immutable" }] },
      // Google font files: each address names one file that never changes, so the CDN keeps each for a year (Google sends
      // its own cache time to browsers). Image copies (/_img) set their own cache times in /cdn/img.
      {
        source: "/_font/:path*",
        headers: [
          { key: "x-vercel-enable-rewrite-caching", value: "1" },
          { key: "CDN-Cache-Control", value: "max-age=31536000" },
          { key: "x-content-type-options", value: "nosniff" },
        ],
      },
    ];
  },
  // Courses and Community moved into one "Courses & Community" area (docs/COURSES.md "Courses & Community area"): old
  // links in emails, help articles and bookmarks open the same page there (the query string, e.g. ?tab=students, is kept).
  async redirects() {
    return [
      { source: "/s/:sub/courses", destination: "/s/:sub/learning/courses", permanent: false },
      { source: "/s/:sub/courses/:path*", destination: "/s/:sub/learning/courses/:path*", permanent: false },
      { source: "/s/:sub/community", destination: "/s/:sub/learning/community", permanent: false },
      { source: "/s/:sub/community/:path*", destination: "/s/:sub/learning/community/:path*", permanent: false },
    ];
  },
  async rewrites() {
    return { beforeFiles: [...imageVariantRewrites(), ...fontRewrites(), ...pagesHostRewrites(process.env), ...clientDomainRewrites(process.env)], afterFiles: [], fallback: [] };
  },
  // Vercel's build skips the type check (about half its build time, which is billed): CI's `pnpm typecheck` and its
  // own `next build` check every pull request and every push to main. VERCEL_TYPECHECK=1 turns it back on
  // (docs/VERCEL-BUILDS.md). Local and CI builds always check.
  typescript: { ignoreBuildErrors: process.env.VERCEL === "1" && process.env.VERCEL_TYPECHECK !== "1" },
  experimental: {
    // Logo (1 MB) and conversation attachment (10 MB) uploads go through server actions.
    serverActions: { bodySizeLimit: "11mb" },
    // Client router cache: a page visited in the last 30 s opens instantly when you click back to it.
    // Saving anything still refreshes it (server actions revalidate), so data you change is never stale.
    // `static` also bounds a page fetched ahead on hover (components/intent-link.tsx): kept 30 s (the lowest allowed).
    staleTimes: { dynamic: 30, static: 30 },
    // `next start` loads every route's code after it starts; Vercel's servers skip that. apps/e2e/perf/cold-start.ts
    // turns it off (COLD_NO_PRELOAD) so a local cold start is measured as Vercel runs one.
    ...(process.env.COLD_NO_PRELOAD ? { preloadEntriesOnStart: false } : {}),
  },
};

/**
 * The public keys that sign Supabase access tokens, fetched once at build time and built in as SUPABASE_JWKS_BUILT, so
 * a fresh server instance verifies its first request without waiting for Supabase (lib/supabase/jwks.ts). Skipped
 * (and harmless) when Supabase can't be reached from the build, or isn't a hosted project.
 */
async function buildTimeSigningKeys(): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url?.startsWith("https://") || !key) return null;
  try {
    const res = await fetch(`${url}/auth/v1/.well-known/jwks.json`, { headers: { apikey: key }, signal: AbortSignal.timeout(3_000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { keys?: unknown };
    return Array.isArray(body.keys) && body.keys.length ? JSON.stringify({ keys: body.keys }) : null;
  } catch {
    return null;
  }
}

// Sentry: uploads source maps (readable production stack traces) when SENTRY_AUTH_TOKEN is set at
// build time, then removes them from the deployment. Without the token the build works as before.
const sentryConfig = withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  widenClientFileUpload: true,
  telemetry: false,
  // No tunnel: the browser sends straight to Sentry (a tunnel would route every event through our functions).
  tunnelRoute: false,
  // No build-time instrumentation of server packages (postgres, Supabase, AI SDKs). It bundled a second copy of Sentry
  // (~3.8 MB of source) into the proxy, which every fresh instance compiles and runs before its first request: turning
  // it off took ~250 ms off a cold start (docs/ARCHITECTURE.md "Cold starts"). Errors and sampled traces still come
  // in; traces just lose the automatic database and AI call spans.
  buildTimeInstrumentation: false,
});

export default async function config(phase: string): Promise<NextConfig> {
  if (phase !== PHASE_PRODUCTION_BUILD) return sentryConfig;
  const keys = await buildTimeSigningKeys();
  return keys ? { ...sentryConfig, env: { ...sentryConfig.env, SUPABASE_JWKS_BUILT: keys } } : sentryConfig;
}
