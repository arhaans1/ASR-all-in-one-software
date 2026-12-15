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

/** Where a link goes within the account, comparable across its addresses: a page by its slug, else its path. */
function stepKey(u: URL, subAccountId: string, siteHost: string, appHost: string | null): string {
  const page = PAGE_PATH.exec(u.pathname);
  if (page) return page[1]!.toLowerCase() === subAccountId.toLowerCase() ? `page:${page[2]!.toLowerCase()}` : `${u.host}${u.pathname}`;
  const own = u.host === siteHost || (appHost !== null && u.host === appHost);
  if (own && SHARED_PATH.test(u.pathname)) return `path:${u.pathname.replace(/\/+$/, "")}`;
  const slug = u.host === siteHost && u.host !== appHost ? SITE_PATH.exec(u.pathname)?.[1] : undefined;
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
      return stepKey(to, at.subAccountId, from.host, appHost) === stepKey(after, at.subAccountId, from.host, appHost);
    });
  } catch (error) {
    console.warn("booking step check failed", (error as Error).message);
    return false;
  }
}
