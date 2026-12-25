import { domains, pages, siteRedirects, type UserTx } from "@asr/db";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { cleanPopupImage } from "./popup-header";
import { isPortalPath } from "./portal-paths";

export { isPortalPath };

/**
 * Client domains' sitemap, robots.txt and URL redirects (docs/FUNNELS.md "Sitemap, robots.txt and redirects"). The
 * team manages them as themselves (admins write, as for domains); visitors are served through
 * app.domain_redirect and app.domain_site_files (withAnon).
 */

export const MAX_REDIRECTS_PER_DOMAIN = 1000;
const ADMIN_ONLY = "Only admins can change a domain's redirects and site settings.";

/**
 * The address to redirect from, as stored: "/Old-Page/?x=1" → "/old-page". A full link on any host is cut to its
 * path. The domain's root can't be redirected (choose its home page instead).
 */
export function normalizeRedirectPath(input: string): string {
  let p = input.trim();
  p = p.replace(/^https?:\/\/[^/]+/i, "");
  p = p.split(/[?#]/)[0]!;
  if (!p.startsWith("/")) p = `/${p}`;
  p = p.replace(/\/{2,}/g, "/").replace(/\/+$/, "").toLowerCase();
  if (!p) throw new UserFacingError("The domain's home address can't be redirected; choose its home page instead.");
  try {
    // Typed characters such as spaces or accents become their %-encoded form.
    p = encodeURI(decodeURI(p)).toLowerCase();
  } catch {
    throw new UserFacingError("That address has a broken %-code.");
  }
  if (p.length > 501 || !/^\/[a-z0-9._~!*+,=:@%/()-]+$/.test(p)) throw new UserFacingError("Use an address like /old-page (letters, numbers, dashes and slashes).");
  return p;
}

/** Where to send visitors: a full http(s) link, or a path on the same domain ("/new-page"). */
export function normalizeRedirectTarget(input: string): string {
  const t = input.trim();
  if (!t) throw new UserFacingError("Enter where to send visitors.");
  if (t.length > 2000) throw new UserFacingError("That link is too long.");
  if (t.startsWith("//") || t.startsWith("\\")) throw new UserFacingError("Enter a full link (https://…) or a path on this domain (/new-page).");
  if (t.startsWith("/")) {
    if (/\s/.test(t)) throw new UserFacingError("A path can't contain spaces.");
    return t;
  }
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`);
  } catch {
    throw new UserFacingError("Enter a full link (https://…) or a path on this domain (/new-page).");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new UserFacingError("Links must start with https:// or http://.");
  if (!url.hostname.includes(".")) throw new UserFacingError("Enter a full link (https://…) or a path on this domain (/new-page).");
  return url.toString();
}

function friendly(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError(ADMIN_ONLY);
  if (isUniqueViolation(error)) throw new UserFacingError("That address already redirects somewhere on this domain.");
  throw error;
}

/**
 * A domain's redirects, by address, with whether a live page at the same address takes precedence: one of the account's
 * published pages, or on a member portal's domain one of the portal's own pages.
 */
export async function listRedirects(tx: UserTx, subAccountId: string, domainId: string) {
  const rows = await tx
    .select({ id: siteRedirects.id, path: siteRedirects.path, target: siteRedirects.target, permanent: siteRedirects.permanent, updatedAt: siteRedirects.updatedAt })
    .from(siteRedirects)
    .where(and(eq(siteRedirects.subAccountId, subAccountId), eq(siteRedirects.domainId, domainId)))
    .orderBy(asc(siteRedirects.path));
  const [d] = await tx.select({ purpose: domains.purpose }).from(domains).where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId)));
  if (d?.purpose === "portal") return rows.map((r) => ({ ...r, hiddenByPage: isPortalPath(r.path) }));
  const live = new Set(
    (await tx.select({ slug: pages.slug }).from(pages).where(and(eq(pages.subAccountId, subAccountId), isNotNull(pages.publishedContent)))).map((p) => `/${p.slug}`),
  );
  return rows.map((r) => ({ ...r, hiddenByPage: live.has(r.path) }));
}

async function domainOf(tx: UserTx, subAccountId: string, domainId: string) {
  const [d] = await tx.select({ id: domains.id, hostname: domains.hostname }).from(domains).where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId)));
  if (!d) throw new UserFacingError("That domain isn't connected to this client account.");
  return d;
}

/**
 * Adds a redirect, or changes the one already at that address (same domain). Without `permanent`, a new one is permanent
 * and an existing one keeps its type.
 */
export async function saveRedirect(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: { domainId: string; path: string; target: string; permanent?: boolean },
) {
  const d = await domainOf(tx, scope.subAccountId, input.domainId);
  const path = normalizeRedirectPath(input.path);
  const target = normalizeRedirectTarget(input.target);
  const bare = target.split(/[?#]/)[0]!.replace(/\/+$/, "").toLowerCase();
  if (bare === path || bare === `https://${d.hostname}${path}` || bare === `http://${d.hostname}${path}`) {
    throw new UserFacingError("A redirect can't point to itself.");
  }
  const [{ n, here } = { n: 0, here: false }] = await tx
    .select({ n: sql<number>`count(*)::int`, here: sql<boolean>`coalesce(bool_or(${siteRedirects.path} = ${path}), false)` })
    .from(siteRedirects)
    .where(eq(siteRedirects.domainId, d.id));
  if (!here && n >= MAX_REDIRECTS_PER_DOMAIN) throw new UserFacingError(`A domain can have up to ${MAX_REDIRECTS_PER_DOMAIN.toLocaleString("en-IN")} redirects.`);
  try {
    const [row] = await tx
      .insert(siteRedirects)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, domainId: d.id, path, target, permanent: input.permanent ?? true, createdBy: scope.userId })
      .onConflictDoUpdate({ target: [siteRedirects.domainId, siteRedirects.path], set: { target, ...(input.permanent === undefined ? {} : { permanent: input.permanent }) } })
      .returning({ id: siteRedirects.id, path: siteRedirects.path, target: siteRedirects.target, permanent: siteRedirects.permanent });
    return row!;
  } catch (error) {
    friendly(error);
  }
}

export async function removeRedirect(tx: UserTx, subAccountId: string, redirectId: string) {
  try {
    const rows = await tx.delete(siteRedirects).where(and(eq(siteRedirects.subAccountId, subAccountId), eq(siteRedirects.id, redirectId))).returning({ id: siteRedirects.id });
    if (!rows.length) throw new UserFacingError("No redirect with that id here, or you can't remove it.");
  } catch (error) {
    friendly(error);
  }
}

/** The domain's own robots.txt; empty text goes back to the default (allow everything). */
export async function setRobotsTxt(tx: UserTx, subAccountId: string, domainId: string, text: string | null) {
  await domainOf(tx, subAccountId, domainId);
  const value = (text ?? "").replace(/\r\n/g, "\n").trim();
  if (value.length > 10_000) throw new UserFacingError("Keep robots.txt under 10,000 characters.");
  try {
    const rows = await tx
      .update(domains)
      .set({ robotsTxt: value || null })
      .where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId)))
      .returning({ id: domains.id });
    if (!rows.length) throw new UserFacingError(ADMIN_ONLY);
  } catch (error) {
    friendly(error);
  }
}

/** The domain's 404 page (one of the account's pages; null = the standard "not found") and favicon (https image). */
export async function setDomainSiteSettings(tx: UserTx, subAccountId: string, domainId: string, input: { notFoundPageId?: string | null; faviconUrl?: string | null }) {
  await domainOf(tx, subAccountId, domainId);
  const set: { notFoundPageId?: string | null; faviconUrl?: string | null } = {};
  if (input.notFoundPageId !== undefined) {
    if (input.notFoundPageId) {
      const [p] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, input.notFoundPageId)));
      if (!p) throw new UserFacingError("Pick one of this client account's pages for the 404 page.");
    }
    set.notFoundPageId = input.notFoundPageId || null;
  }
  if (input.faviconUrl !== undefined) {
    const raw = (input.faviconUrl ?? "").trim();
    const url = raw ? cleanPopupImage(raw) : null;
    if (raw && !url) throw new UserFacingError("Use an https:// image link for the favicon.");
    set.faviconUrl = url;
  }
  if (!Object.keys(set).length) return;
  try {
    const rows = await tx.update(domains).set(set).where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId))).returning({ id: domains.id });
    if (!rows.length) throw new UserFacingError(ADMIN_ONLY);
  } catch (error) {
    friendly(error);
  }
}

export async function getDomainSiteSettings(tx: UserTx, subAccountId: string, domainId: string) {
  const [d] = await tx
    .select({ robotsTxt: domains.robotsTxt, notFoundPageId: domains.notFoundPageId, faviconUrl: domains.faviconUrl })
    .from(domains)
    .where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId)));
  return d ?? null;
}

export async function getRobotsTxt(tx: UserTx, subAccountId: string, domainId: string) {
  const [d] = await tx.select({ robotsTxt: domains.robotsTxt }).from(domains).where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId)));
  return d?.robotsTxt ?? null;
}

// ── For visitors ──────────────────────────────────────────────────────────────────────────────────────────────

/** For visitors (withAnon): where `path` on `hostname` redirects to, or null. */
export async function domainRedirect(tx: UserTx, hostname: string, path: string): Promise<{ target: string; permanent: boolean } | null> {
  if (!hostname || path.length > 600) return null;
  const rows = await tx.execute<{ target: string; permanent: boolean }>(sql`select target, permanent from app.domain_redirect(${hostname}, ${path})`);
  return rows[0] ? { target: rows[0].target, permanent: rows[0].permanent } : null;
}

export type DomainSiteFiles = { robots: string | null; home: string | null; pages: { slug: string; updatedAt: string | null }[] };

/** For visitors (withAnon): what /robots.txt and /sitemap.xml show on a client domain, or null. */
export async function domainSiteFiles(tx: UserTx, hostname: string): Promise<DomainSiteFiles | null> {
  if (!hostname) return null;
  const rows = await tx.execute<{ j: DomainSiteFiles | null }>(sql`select app.domain_site_files(${hostname}) as j`);
  return rows[0]?.j ?? null;
}

/** Set by the proxy only (dropped from incoming requests): "<account id>/<slug>" of the domain's 404 page. */
export const NOT_FOUND_PAGE_HEADER = "x-asr-not-found-page";

export type DomainSettings = { notFound: string | null; favicon: string | null };

/** For visitors (withAnon): the domain's published 404 page's address and its favicon, or null for an unknown domain. */
export async function domainSettings(tx: UserTx, hostname: string): Promise<DomainSettings | null> {
  if (!hostname) return null;
  const rows = await tx.execute<{ j: DomainSettings | null }>(sql`select app.domain_settings(${hostname}) as j`);
  return rows[0]?.j ?? null;
}

/** The redirect's full address: the visitor's query string is kept when the target has none (UTMs survive). */
export function redirectLocation(target: string, origin: string, search: string) {
  const url = new URL(target, origin);
  if (!url.search && search && search !== "?") url.search = search;
  return url.toString();
}

/** Library files' public links (docs/ONBOARDING-REVAMP.md §4 "Public links"), on every address: never for search engines. */
export const FILES_DISALLOW = "Disallow: /files/";

/** `own` with FILES_DISALLOW in every group (a crawler reads only the group that names it), and in one for the rest. */
function withFilesDisallowed(own: string) {
  const lines = own.split(/\r?\n/);
  const agent = (l: string | undefined) => /^\s*user-agent\s*:/i.test(l ?? "");
  // The next line that says something: blank lines and comments between two User-agent lines keep them in one group.
  const next = (i: number) => lines.slice(i + 1).find((l) => l.replace(/#.*/, "").trim());
  const out = lines.flatMap((l, i) => (agent(l) && !agent(next(i)) ? [l, FILES_DISALLOW] : [l]));
  if (!lines.some((l) => /^\s*user-agent\s*:\s*\*/i.test(l))) out.push("", "User-agent: *", FILES_DISALLOW);
  return out.join("\n");
}

/** robots.txt: the domain's own text (with the sitemap added when it doesn't name one), or allow everything; never /files/. */
export function robotsTxt(files: Pick<DomainSiteFiles, "robots"> | null, hostname: string) {
  const sitemap = `Sitemap: https://${hostname}/sitemap.xml`;
  const own = files?.robots?.trim();
  if (own) return `${withFilesDisallowed(own)}\n${/^sitemap:/im.test(own) ? "" : `\n${sitemap}\n`}`;
  return `User-agent: *\nAllow: /\n${FILES_DISALLOW}\n\n${sitemap}\n`;
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** sitemap.xml: the home page at the root, then every other published page. */
export function sitemapXml(files: DomainSiteFiles, hostname: string) {
  const entry = (path: string, updated: string | null) =>
    `<url><loc>${xml(`https://${hostname}${path}`)}</loc>${updated ? `<lastmod>${new Date(updated).toISOString()}</lastmod>` : ""}</url>`;
  const home = files.home ? files.pages.find((p) => p.slug === files.home) : null;
  const urls = [
    home ? entry("/", home.updatedAt) : null,
    ...files.pages.filter((p) => p.slug !== files.home).map((p) => entry(`/${p.slug}`, p.updatedAt)),
  ].filter(Boolean);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}
