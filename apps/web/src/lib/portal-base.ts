import "server-only";
import { headers } from "next/headers";
import { PORTAL_HEADER, PORTAL_SLUG_HEADER } from "@/lib/edge-routes";

/**
 * Where the member portal's pages live for this visit: "" on the account's own portal domain (the proxy says so,
 * docs/COURSES.md "Portal domain"), "/learn/<slug>" at its address name ("Portal address"), else "/learn/<account>".
 * Links are `${base}/courses…`; the home page is `portalHome`.
 */
export async function portalBase(subAccountId: string): Promise<string> {
  const h = await headers();
  if (h.get(PORTAL_HEADER) === subAccountId) return "";
  const named = h.get(PORTAL_SLUG_HEADER);
  if (named?.startsWith(`${subAccountId} `)) return `/learn/${named.slice(subAccountId.length + 1)}`;
  return `/learn/${subAccountId}`;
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
 * and /learn/<account>, which old links still open.
 */
export function portalCookiePaths(subAccountId: string, base: string): string[] {
  return [...new Set([base || "/", `/learn/${subAccountId}`])];
}
