/**
 * Published pages on clients' own domains come from the edge cache (docs/FUNNELS.md "Speed"). This file has no
 * database code: the proxy (which runs at the edge, far from the database) uses it.
 *
 * - The proxy asks "which account and page live at <host>/<slug>?" from /api/site-route/<host>/<slug>, an edge-cached
 *   answer, instead of the database, and rewrites the visit to a cached page (/cdn/html or /cdn/page) when it can.
 * - Every cached answer and page carries its account's tag (`site:<account id>`) and its host's (`domain:<host>`). A
 *   change to anything a live page shows marks those tags in the database (migration 0844); the every-minute tick purges
 *   them, and publishing purges at once.
 */

export const siteCacheTag = (subAccountId: string) => `site:${subAccountId}`;
export const domainCacheTag = (host: string) => `domain:${host.toLowerCase()}`;

/** Cached pages refresh at least this often even with no change (booking pages: their busy times, every minute). */
export const PUBLIC_PAGE_REVALIDATE = 3600;
export const BOOKING_PAGE_REVALIDATE = 60;

/** The slug segment of /api/site-route for a domain's home page ("/"): never a page slug ([a-z0-9-]). */
export const HOME_ROUTE_SLUG = "_";

/** What the proxy needs to send a visit to a domain's page. `kind` null: nothing is live there (404, old address, redirect). */
export type SiteRoute = {
  subAccountId: string | null;
  slug: string | null;
  kind: "html" | "sections" | null;
  /** The page shows each visitor something of their own (a running split test, a paid video's watch page): never cached. */
  dynamic: boolean;
  /** A page built from sections that renders light (no Order form section; docs/FUNNELS.md "Speed"). */
  light?: boolean;
  /** The account's member portal domain (docs/COURSES.md "Portal domain"): every visit goes to the portal. */
  portal?: boolean;
  /** Which of the account's portals the domain serves (docs/MULTI-PORTAL.md); the first portal's id is the account's. */
  portalId?: string;
};

const HOST = /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const SLUG = /^[a-z0-9-]{1,64}$/;
export const isRouteHost = (host: string) => HOST.test(host);
export const isRouteSlug = (slug: string) => slug === HOME_ROUTE_SLUG || SLUG.test(slug);

export function parseSiteRoute(value: unknown): SiteRoute | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const id = typeof v.subAccountId === "string" && /^[0-9a-f-]{36}$/i.test(v.subAccountId) ? v.subAccountId : null;
  const slug = typeof v.slug === "string" && SLUG.test(v.slug) ? v.slug : null;
  const kind = v.kind === "html" || v.kind === "sections" ? v.kind : null;
  return {
    subAccountId: id,
    slug,
    kind: id && slug ? kind : null,
    dynamic: v.dynamic === true,
    ...(v.light === true && kind === "sections" ? { light: true } : {}),
    ...(v.portal === true && id ? { portal: true, portalId: typeof v.portalId === "string" && /^[0-9a-f-]{36}$/i.test(v.portalId) ? v.portalId : id } : {}),
  };
}

/**
 * What the proxy needs to send a visit to a page's /p/<account>/<slug> address, from /api/page-route/<account>/<slug> (an
 * edge-cached answer, like /api/site-route for domains). `kind` null: nothing is live there.
 */
export type PageRoute = { kind: "html" | "sections" | null; light: boolean };

export function parsePageRoute(value: unknown): PageRoute | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const kind = v.kind === "html" || v.kind === "sections" ? v.kind : null;
  return { kind, light: kind === "sections" && v.light === true };
}

/**
 * Query parameters the server reads on a page (everything else, like utm_* and fbclid, is read by the page itself and the
 * tracker's cookie): a thank-you page after paying (asr_ty) and a paid video's watch link (v). Visits with one of them are
 * rendered for that visitor.
 */
const PERSONAL_PARAMS = ["asr_ty", "v"];
/**
 * Cookies that make a visit personal: a paid video's watch pass (paid-vsl.ts VSL_PASS_COOKIE, set for the watch page's
 * own path) and the after-payment reference it moved there. An unlocked page is never cached or shown to anyone else.
 */
export const PERSONAL_COOKIES = ["asr_vw", "asr_vty"] as const;
export const hasPersonalParams = (search: URLSearchParams, cookies?: { has(name: string): boolean } | null) =>
  PERSONAL_PARAMS.some((p) => search.has(p)) || (!!cookies && PERSONAL_COOKIES.some((c) => cookies.has(c)));

/** A pop-up or embedded form from forms.js (the visitor's tracking after #, not in the address) can come from the cache. */
export function cachedFormMode(search: URLSearchParams): "popup" | "embed" | null {
  if (search.get("embed") !== "1" || search.get("asr_parent") !== "1" || search.has("asr_trk")) return null;
  const style = search.get("asr_style") ?? "";
  if (style.length > 3000 || !/^[A-Za-z0-9_-]*$/.test(style)) return null;
  return search.get("asr_popup") === "1" ? "popup" : "embed";
}

// ── The member portal's address (/learn/<slug>, docs/COURSES.md "Portal address") ──────────────

/** A portal address name: 3–32 lowercase letters, numbers and hyphens (never an account id, which is 36 long). */
export const PORTAL_SLUG = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A /learn/<key> the proxy looks up: a portal's id (an account's first portal has the account's id) or its address name. */
export const isPortalKey = (key: string) => ACCOUNT_ID.test(key) || PORTAL_SLUG.test(key);
/** The edge-cached answer for /learn/<key>, purged when an account's portal address changes. */
export const portalRouteTag = (key: string) => `portal-route:${key}`;

/**
 * Which account and which of its portals /learn/<key> belongs to (docs/MULTI-PORTAL.md), and the portal's address name
 * (null: none). All null: nobody's. An answer without `portalId` (cached before portals) is the account's first portal.
 */
export type PortalRoute = { subAccountId: string | null; slug: string | null; portalId: string | null };

export function parsePortalRoute(value: unknown): PortalRoute | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const id = typeof v.subAccountId === "string" && ACCOUNT_ID.test(v.subAccountId) ? v.subAccountId : null;
  const portalId = id ? (typeof v.portalId === "string" && ACCOUNT_ID.test(v.portalId) ? v.portalId : id) : null;
  return { subAccountId: id, slug: id && typeof v.slug === "string" && PORTAL_SLUG.test(v.slug) ? v.slug : null, portalId };
}
