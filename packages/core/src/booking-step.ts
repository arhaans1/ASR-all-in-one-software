// A form on a funnel step that also has a booking calendar (docs/CALENDARS.md "Booking calendar in a funnel"): the form
// only saves the visitor's details, and the calendar takes them on to the funnel's next step once they've booked. If
// the form also sent them to that step, they'd skip the booking (no appointment, no Schedule event).
import type { UserTx } from "@asr/db";
import { resolveDomain } from "./domains";
import { pageShowsCalendar } from "./page-calendar";
import { getPublishedPage } from "./pages";
import { appOrigin } from "./trigger-links";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// /p/<account>/<slug>, or /site/<account>/<slug>: the sandboxed frame an HTML page runs in on the app's own address.
const PAGE_PATH = new RegExp(`^/(?:p|site)/(${UUID})/([a-z0-9-]{1,64})/?$`, "i");
const SITE_PATH = /^\/([a-z0-9-]{1,64})?\/?$/i;
/** App paths every address serves as they are (the checkout, booking pages…; domain-links.ts). */
const SHARED_PATH = /^\/(pay|book|f|w|l|u|learn)\//;

function parse(url: string | null | undefined): URL | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

/**
 * Where a link goes within the account, comparable across its addresses: a page by its slug, else its path.
 * `siteHosts`: the account's own domains among the addresses compared (the form page's, and the account's site domains).
 */
function stepKey(u: URL, subAccountId: string, siteHosts: Set<string>, appHost: string | null): string {
  const page = PAGE_PATH.exec(u.pathname);
  if (page) return page[1]!.toLowerCase() === subAccountId.toLowerCase() ? `page:${page[2]!.toLowerCase()}` : `${u.host}${u.pathname}`;
  const own = siteHosts.has(u.host) || (appHost !== null && u.host === appHost);
  if (own && SHARED_PATH.test(u.pathname)) return `path:${u.pathname.replace(/\/+$/, "")}`;
  const slug = siteHosts.has(u.host) && u.host !== appHost ? SITE_PATH.exec(u.pathname)?.[1] : undefined;
  if (slug) return `page:${slug.toLowerCase()}`;
  return `${u.host}${u.pathname.replace(/\/+$/, "")}`;
}

/** The published page at an address (the app's /p/<account>/<slug> or its /site frame, or a client's own domain), for visitors. */
async function pageAt(tx: UserTx, u: URL, appHost: string | null) {
  const page = PAGE_PATH.exec(u.pathname);
  if (page) return { subAccountId: page[1]!.toLowerCase(), slug: page[2]!.toLowerCase() };
  if (appHost !== null && u.host === appHost) return null;
  const m = SITE_PATH.exec(u.pathname);
  if (!m) return null;
  const domain = await resolveDomain(tx, u.hostname);
  if (!domain || domain.purpose !== "site") return null;
  const slug = m[1]?.toLowerCase() ?? domain.homeSlug;
  return slug ? { subAccountId: domain.subAccountId, slug } : null;
}

/** The published page of this account behind a link (relative, the app's address or the account's own domain), else null. */
export async function publishedPageAt(tx: UserTx, url: string, subAccountId: string) {
  const u = parse(url.startsWith("/") ? `${appOrigin() ?? "https://app.invalid"}${url}` : url);
  if (!u) return null;
  return tx
    .transaction(async (sp) => {
      const at = await pageAt(sp, u, parse(appOrigin())?.host ?? null);
      return at && at.subAccountId === subAccountId.toLowerCase() ? getPublishedPage(sp, at.subAccountId, at.slug) : null;
    })
    .catch(() => null);
}

/**
 * For visitors (withAnon), after a form was sent from `pageUrl`: true when that page is a funnel step with a booking
 * calendar on it and the form's redirect goes where the calendar goes once booked (the funnel's next step). The form
 * then shows its thank-you message instead, and the visitor books. Never throws (a failed check keeps the redirect).
 */
export async function formSkipsBooking(tx: UserTx, pageUrl: string | null | undefined, redirectUrl: string | null | undefined): Promise<boolean> {
  const from = parse(pageUrl);
  const to = parse(redirectUrl);
  if (!from || !to) return false;
  try {
    // In a savepoint: the form's submission in the same transaction is kept whatever happens here.
    return await tx.transaction(async (sp) => {
      const appHost = parse(appOrigin())?.host ?? null;
      const at = await pageAt(sp, from, appHost);
      if (!at) return false;
      const page = await getPublishedPage(sp, at.subAccountId, at.slug);
      if (!page?.afterBooking || !pageShowsCalendar(page.content)) return false;
      const after = parse(page.afterBooking);
      if (!after) return false;
      // The next step can be on the account's domain while the form is on the app's address (or the other way round).
      const siteHosts = new Set([from.host]);
      for (const u of [to, after]) {
        if (siteHosts.has(u.host) || u.host === appHost || u.port) continue;
        const d = await resolveDomain(sp, u.hostname);
        if (d?.purpose === "site" && d.subAccountId === at.subAccountId) siteHosts.add(u.host);
      }
      return stepKey(to, at.subAccountId, siteHosts, appHost) === stepKey(after, at.subAccountId, siteHosts, appHost);
    });
  } catch (error) {
    console.warn("booking step check failed", (error as Error).message);
    return false;
  }
}

/**
 * A paid booking's next step as booking.js or the booking widget sent it (the page's afterBooking, or its
 * data-asr-redirect): kept for /pay/return only when it's on the address they booked on (`origin`) or on one of the
 * account's own site domains (a page on the app's address whose next step is live on the domain; docs/CALENDARS.md).
 * app.appointment_set_after_url checks the same. withService or withAnon.
 */
export async function paidBookingNextUrl(tx: UserTx, next: unknown, origin: string, subAccountId: string): Promise<string | null> {
  if (typeof next !== "string" || next.length > 1000 || /\s/.test(next)) return null;
  if (next.startsWith(`${origin}/`)) return next;
  const u = parse(next);
  if (!u || u.protocol !== "https:" || u.port || u.username || u.password || !next.startsWith(`https://${u.host}/`)) return null;
  const d = await tx.transaction((sp) => resolveDomain(sp, u.hostname)).catch(() => null);
  return d?.purpose === "site" && d.subAccountId === subAccountId ? next : null;
}
