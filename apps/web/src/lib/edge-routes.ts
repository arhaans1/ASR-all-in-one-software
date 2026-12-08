/**
 * Clients' own domains without the proxy (docs/FUNNELS.md "Speed (edge cache)"). This file has no imports: next.config
 * loads it at build time.
 *
 * A visit to a client domain's home page (/) or a page address (/<slug>) is rewritten by the CDN's routing itself (the
 * rules below, compiled into the deployment) to /cdn/site/<host>/<slug>, an edge-cached response: after the first visit
 * no function runs and the database isn't asked, however long the page sat idle. The proxy (proxy.ts) skips exactly these
 * visits (its matcher, kept in step by test/edge-routes.test.ts) and still handles everything else on a client domain:
 * other paths (robots.txt, /f/…, /pay/…), a running split test (the `_asr_ab` cookie), thank-you pages after paying
 * (?asr_ty), paid video watch links (?v), React navigations and server actions, and signed-in people (agencies' own app
 * domains).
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

/** Set by a page with a running split test (for its own address): the visitor's next views go through the proxy, which picks their version. */
export const AB_COOKIE = "_asr_ab";

/** Signed-in people (Supabase's session cookie, sb-<project>-auth-token[.n]) always go through the proxy. */
export const SESSION_COOKIE_PATTERN = ".*sb-[^=;]*-auth-token.*";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The app's own hosts as one anchored pattern (localhost, *.vercel.app, APP_URL's host, APP_HOSTNAMES). */
export function appHostPattern(env: Record<string, string | undefined> = process.env): string {
  const main = (env.APP_URL ?? "").replace(/^https?:\/\//, "").replace(/[/:].*$/, "").toLowerCase();
  const configured = (env.APP_HOSTNAMES ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  const hosts = [...new Set([main, ...configured].filter((h) => /^[a-z0-9.-]+$/.test(h)))].map(escape);
  return `(?:localhost|127\\.0\\.0\\.1|[a-z0-9.-]+\\.vercel\\.app${hosts.map((h) => `|${h}`).join("")})(?::\\d+)?`;
}

type Has = { type: "header" | "cookie" | "query" | "host"; key?: string; value?: string };
type Rewrite = { source: string; destination: string; has?: Has[]; missing?: Has[] };

/** Visits that need the proxy even at a page address (the proxy's matcher has the same list). */
const NEEDS_PROXY: Has[] = [
  { type: "cookie", key: AB_COOKIE },
  { type: "query", key: "asr_ty" },
  { type: "query", key: "v" },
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
