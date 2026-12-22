import { BOOKING_SCRIPT_TAG, nextStepMeta, usesBookingScript, buildTrackingParts, LATIN_LETTERS, pageImageVariants, r2PublicBase, selfHostPageFonts, speedUpHtml, formsScriptTag, injectTrackerIntoHtml, injectTrackingIntoHtml, pageEventToken, renderSiteHtml, trackerScript, usesFormsScript, type BrowserPixelEvent, type PageImages, type PublishedTracking, type TrackingValues } from "@asr/core";
import { inlineVideos } from "@asr/core/inline-videos";
import { getDatabase, withAnon } from "@asr/db";
import { pageFrameScript, type FrameContext } from "./pages-frame";

// Images in the project's public storage get resized copies: their stored copies, else /api/thumb (docs/FUNNELS.md "Speed").
const STORAGE = process.env.NEXT_PUBLIC_SUPABASE_URL ? `${process.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, "")}/storage/v1/object/public/` : undefined;
// Library images kept in Cloudflare R2 (docs/R2.md): resized through /api/thumb (R2 images have no stored copies).
const R2 = r2PublicBase() || undefined;

/**
 * A published website page (a whole HTML document) as visitors get it: the site's, funnel's and page's tracking (Meta
 * Pixel, head / body code), the native tracker first in <head> (it fills every form's tracking inputs) and, for custom
 * forms, pop-up buttons and embeds (docs/CUSTOM-PAGES.md), the forms script right after it.
 *
 * `fields` is this visit's tracking. Pages from the edge cache pass none: the tracker reads the visit from the proxy's
 * short-lived cookie instead (docs/FUNNELS.md "Speed"). Its Google Fonts come from this site, cut to the page's characters.
 */
export async function siteHtmlDocument(input: {
  page: { id: string; content: { html?: string; headCode?: string; bodyCode?: string; seo?: { noindex?: boolean } }; afterBooking?: string | null; afterBookingPage?: boolean };
  tracking: PublishedTracking | null;
  paid?: BrowserPixelEvent | null;
  clientDomain: boolean;
  notFound?: boolean;
  fields: TrackingValues;
  /** On the isolated pages host: the page around it (lib/pages-frame.ts). */
  frame?: Pick<FrameContext, "url" | "referrer">;
  /** The page's Library images with stored copies (looked up here when not given). */
  images?: PageImages;
}): Promise<string> {
  const { page, tracking } = input;
  const images = input.images ?? (await loadPageImages(page.id));
  const html = page.content.html ?? "";
  // A page with pop-up forms keeps every basic Latin letter in its fonts: the pop-up's header (forms.js) uses them.
  const fonted = await selfHostPageFonts(inlineVideos(renderSiteHtml(html, page.id)), fetch, usesFormsScript(html) ? LATIN_LETTERS : "");
  let withCode = injectTrackingIntoHtml(speedUpHtml(fonted, { storage: STORAGE, r2: R2, images }), buildTrackingParts(tracking, page.content, input.paid ? [input.paid] : [], { ga4: input.clientDomain, clarity: input.clientDomain }));
  // On a client's domain: the domain's favicon unless the page names its own (docs/FUNNELS.md "Site settings").
  if (input.clientDomain && !/<link[^>]+rel=["']?(?:shortcut )?icon/i.test(withCode)) withCode = addToHead(withCode, '<link rel="icon" href="/site-icon">');
  // Shown as the domain's 404 page: still a 404, kept out of search results.
  // On a funnel step: its booking forms go on to the funnel's next step once booked (booking.js reads this).
  const next = nextStepMeta(page.afterBooking, page.afterBookingPage);
  if (next) withCode = addToHead(withCode, next);
  if (input.notFound || page.content.seo?.noindex) withCode = addToHead(withCode, '<meta name="robots" content="noindex">');
  const tracker = trackerScript(input.fields, { autofill: true, pageToken: pageEventToken(page.id), lead: tracking?.lead !== false, names: tracking?.names });
  // The forms script: later when the page only has pop-up buttons, at once for custom or embedded forms.
  // The booking script: booking forms in the page's own design and the visitor's name (docs/CUSTOM-PAGES.md).
  const scripts = [input.frame ? pageFrameScript(input.frame) : "", tracker, usesFormsScript(html) ? formsScriptTag(html) : "", usesBookingScript(html) ? BOOKING_SCRIPT_TAG : ""].filter(Boolean).join("\n");
  return injectTrackerIntoHtml(withCode, scripts);
}

/** The stored copies of a published page's Library images (none when they can't be read: the page uses /api/thumb). */
export function loadPageImages(pageId: string): Promise<PageImages> {
  return withAnon(getDatabase(), (tx) => pageImageVariants(tx, pageId)).catch(() => ({}));
}

/** Puts a tag at the start of <head> (or of the document when it has none). */
function addToHead(html: string, tag: string) {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  return head ? html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length) : tag + html;
}
