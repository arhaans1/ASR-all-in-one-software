import "server-only";
import { headers } from "next/headers";
import { PORTAL_HEADER, PORTAL_ID_HEADER, PORTAL_SLUG_HEADER } from "@/lib/edge-routes";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Which of the account's portals this visit is to (docs/MULTI-PORTAL.md): the proxy says so (PORTAL_ID_HEADER); without
 * it, the account's first portal, whose id is the account's.
 */
export async function portalIdOf(subAccountId: string): Promise<string> {
  const id = (await headers()).get(PORTAL_ID_HEADER);
  return id && UUID.test(id) ? id.toLowerCase() : subAccountId;
}

/**
 * Where the member portal's pages live for this visit: "" on the portal's own domain (the proxy says so,
 * docs/COURSES.md "Portal domain"), "/learn/<slug>" at its address name ("Portal address"), else "/learn/<portal>".
 * Links are `${base}/courses…`; the home page is `portalHome`.
 */
export async function portalBase(subAccountId: string): Promise<string> {
  const h = await headers();
  const portalId = await portalIdOf(subAccountId);
  if (h.get(PORTAL_HEADER) === portalId) return "";
  const named = h.get(PORTAL_SLUG_HEADER);
  if (named?.startsWith(`${portalId} `)) return `/learn/${named.slice(portalId.length + 1)}`;
  return `/learn/${portalId}`;
}

/** The portal's address as people see it ("learn.example.com" or "app.example.com/learn/acme"), like Skool's About card. */
export async function portalAddress(subAccountId: string): Promise<string> {
  const h = await headers();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0]!.trim().replace(/^www\./, "");
  return `${host}${await portalBase(subAccountId)}`;
}

/** The portal's home ("/" on its domain), with an optional query string ("?signedout=1"). */
export const portalHome = (base: string, query = "") => `${base || "/"}${query}`;

/**
 * The paths a portal cookie is set on (or removed from) for this visit: the visit's own base ("/" on the portal domain)
 * and /learn/<portal>, which old links still open. Never another portal's: each portal has its own session.
 */
export function portalCookiePaths(portalId: string, base: string): string[] {
  return [...new Set([base || "/", `/learn/${portalId}`])];
}
