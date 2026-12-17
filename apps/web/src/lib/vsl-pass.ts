import "server-only";
import { openVslWatch, THANK_YOU_PARAM, VSL_PASS_COOKIE, VSL_THANK_YOU_COOKIE, VSL_THANK_YOU_MINUTES, VSL_WATCH_PARAM, vslBookHref, vslBookLink, vslPassCookie, type VslWatchAccess } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import type { VslWatchClient } from "@/components/page/vsl-watch";

/**
 * The paid VSL watch page's pass (docs/FUNNELS.md "Paid VSL call booking"). A visit with the buyer's watch link (?v=) or
 * the after-payment reference (?asr_ty=) is checked once; with access, the browser gets a signed watch-pass cookie for
 * this host and this page's address (httpOnly, Secure, SameSite=Lax) and goes on (303) to the address without the
 * token. Later visits in that browser open from the cookie. The after-payment reference itself moves into a short-lived
 * cookie too, so the page still fires the browser Purchase event with the server's event id.
 */

const run = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);

/**
 * The watch page's "Book your call" link for this buyer, with their contact link also when it's a full link to the
 * account's own domain (next-step.ts vslBookLink). If the domain lookup fails: the links it knows without it.
 */
export async function bookLink(href: string | null | undefined, opts: { subAccountId: string; clientDomain: boolean; contactId?: string | null; host: string }): Promise<string | null> {
  return run((tx) => vslBookLink(tx, href, opts)).catch(() => vslBookHref(href, { ...opts, ownHosts: opts.clientDomain ? [opts.host] : [] }));
}

/** The page's address as the visitor sees it: /<slug> on the client's own domain, else /p/<account>/<slug>. */
export const cleanPagePath = (subAccountId: string, slug: string, clientDomain: boolean) => (clientDomain ? `/${slug}` : `/p/${subAccountId}/${slug}`);

function cookieHeader(c: { name: string; value: string; path: string; maxAge: number }) {
  return `${c.name}=${c.value}; Path=${c.path}; Max-Age=${c.maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

/** Whether the visit carries a token the watch page reads. */
export const hasVslToken = (search: URLSearchParams) => search.has(VSL_WATCH_PARAM) || search.has(THANK_YOU_PARAM);

/**
 * A token visit to a watch page: the 303 to the clean address with the pass set, or null (no token, or no access: the
 * page shows the locked video as before).
 */
export async function vslTokenRedirect(input: { search: URLSearchParams; host: string; pageId: string; subAccountId: string; slug: string; clientDomain: boolean }): Promise<Response | null> {
  if (!input.host || !hasVslToken(input.search)) return null;
  const ref = input.search.get(THANK_YOU_PARAM);
  const access = await openVslWatch(run, input.pageId, { watch: input.search.get(VSL_WATCH_PARAM), thankYou: ref }).catch(() => null);
  if (!access) return null;
  return passRedirect(input, access, ref);
}

function passRedirect(input: { search: URLSearchParams; host: string; pageId: string; subAccountId: string; slug: string; clientDomain: boolean }, access: VslWatchAccess, ref: string | null): Response {
  const path = cleanPagePath(input.subAccountId, input.slug, input.clientDomain);
  const rest = new URLSearchParams(input.search);
  rest.delete(VSL_WATCH_PARAM);
  rest.delete(THANK_YOU_PARAM);
  const qs = rest.toString();
  const headers = new Headers({ location: `${path}${qs ? `?${qs}` : ""}`, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  headers.append("set-cookie", cookieHeader(vslPassCookie(input.host, input.pageId, access.contactId, path)));
  // The Purchase Pixel event after paying: the reference rides along for a few minutes (the page reads it once).
  if (access.source === "payment" && ref && /^[A-Za-z0-9._-]{1,90}$/.test(ref)) {
    headers.append("set-cookie", cookieHeader({ name: VSL_THANK_YOU_COOKIE, value: ref, path, maxAge: VSL_THANK_YOU_MINUTES * 60 }));
  }
  return new Response(null, { status: 303, headers });
}

/** Reads one cookie from a Cookie header. */
export function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}

/** The pass and the after-payment reference this visit's cookies carry. */
export const vslCookies = (header: string | null | undefined) => ({ pass: readCookie(header, VSL_PASS_COOKIE), thankYou: readCookie(header, VSL_THANK_YOU_COOKIE) });

/**
 * What the page's player gets: the watch state, the page's address (for the parts hidden until the video unlocks) and,
 * only once the video is unlocked, the buyer's "Book your call" link and the player's own button (never how they got in).
 */
export const vslClient = (pageId: string, a: VslWatchAccess, unlocked: { bookHref: string | null; buttonHtml: string | null } | null, address: { subAccountId: string; slug: string }): VslWatchClient => ({
  pageId,
  token: a.token,
  firstName: a.firstName,
  watched: a.watched,
  position: a.position,
  unlockSeconds: a.unlockSeconds,
  unlocked: a.unlocked,
  bookHref: a.unlocked ? (unlocked?.bookHref ?? null) : null,
  buttonHtml: a.unlocked ? (unlocked?.buttonHtml ?? null) : null,
  address: { s: address.subAccountId, p: address.slug },
});
