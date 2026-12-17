import "server-only";
import { buildTrackingParts, pageEventToken, publishedPageTracking, thankYouPixelEvent, usesFormsScript, type BrowserPixelEvent, type PageImages, type PublishedPage, type TrackingValues } from "@asr/core";
import { googleFontFamily, googleFontHref, pageFonts } from "@asr/core/fonts";
import { LATIN_LETTERS, pageCharacters, selfHostedFonts } from "@asr/core/html-fonts";
import { popupProductIds } from "@asr/core/page-popup-links";
import { trackerCode } from "@asr/core/tracking";
import { treeCss } from "@asr/core/page-tree/style";
import { getDatabase, withAnon, withService } from "@asr/db";
import type { VslWatchClient } from "@/components/page/vsl-watch";
import { loadSiteChrome } from "@/components/site-chrome";
import { loadPageCalendars, loadPageForms, loadPageReviews } from "@/lib/page-forms";
import { loadPageImages } from "@/lib/site-page-html";
import { visitorContent } from "@/lib/vsl-reveal";
import type { LitePageData } from "@/page-lite/app";
import { PAGE_LITE_CSS, PAGE_LITE_PRELOAD, PAGE_LITE_SCRIPT, renderLitePage } from "@/page-lite/generated";

/** The app's own font (Geist) for pages without page fonts, from Google's copy (cut to the page's characters). */
const GEIST = "https://fonts.googleapis.com/css2?family=Geist:wght@100..900";

/**
 * Pages built from sections can be light (docs/FUNNELS.md "Speed"): all of them except those with an "Order form"
 * section or a "Buy now" pop-up, whose checkout is rendered by the Next.js app on the server, or an "Order
 * confirmation" section, which reads the buyer's order on the server.
 */
export const isLightPage = (content: { html?: string; sections: { type: string }[] } & Parameters<typeof popupProductIds>[0]) =>
  !pageLiteOff() && !content.html && !content.sections.some((s) => s.type === "checkout" || s.type === "orderConfirmation") && !popupProductIds(content).length;

/** PAGE_LITE=off: every built page is rendered by the Next.js app again (a switch if a light page misbehaves). */
export const pageLiteOff = () => process.env.PAGE_LITE === "off";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** JSON safe inside <script> (no "</script>", no HTML comment openers, no line separators). */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/**
 * A published page built from sections as one light HTML document (docs/FUNNELS.md "Speed"): the app's PageRenderer
 * rendered with Preact, its stylesheet inline, its fonts from this site, the tracker, and one small script (plus the
 * lazy parts the page shows) that takes over the HTML, instead of the whole Next.js app. The same as PublishedPageBody
 * (forms, calendars, reviews, the Meta Pixel and head / body code on the client's own domain, the forms script).
 *
 * `cached`: the edge-cached copy, the same for every visitor (no visit's tracking; the tracker reads it from the proxy's
 * cookie), on the client's domain (/cdn/site) or an app address (/cdn/p: no Meta Pixel or custom code there). Otherwise rendered for this visit (`fields`), with a thank-you page's browser Purchase (`thankYou`) and a paid
 * video's watch state (`vsl`).
 */
export async function litePageDocument(input: {
  subAccountId: string;
  page: PublishedPage;
  clientDomain: boolean;
  cached?: boolean;
  fields?: TrackingValues;
  thankYou?: string | null;
  vsl?: VslWatchClient | null;
  appHost?: boolean;
  noindex?: boolean;
  /** The page's Library images with stored copies (looked up here when not given). */
  images?: PageImages;
}): Promise<string> {
  const { subAccountId, page } = input;
  // Parts hidden until the video unlocks, and the player's link and own button, only for a visitor whose video is
  // unlocked (docs/FUNNELS.md "Hide until the video unlocks"); everyone else (and every cached copy) gets their markers.
  const content = visitorContent(page.content, input.vsl?.unlocked === true);
  const [forms, calendars, reviews, tracking, images, chrome] = await Promise.all([
    loadPageForms(subAccountId, content),
    loadPageCalendars(subAccountId, content, [], page.afterBooking ?? null),
    loadPageReviews(subAccountId, content),
    loadTracking(subAccountId, page.id, content, input.thankYou ?? null, input.clientDomain),
    input.images ?? loadPageImages(page.id),
    // A website's header menu and footer; its links are "/<slug>" on the client's domain, "/p/<account>/<slug>" elsewhere.
    loadSiteChrome(page.id, subAccountId, !input.clientDomain),
  ]);
  const data: LitePageData = { content, businessName: page.businessName, forms, calendars, checkouts: {}, reviews, vsl: input.vsl ?? null, images, chrome };
  const rendered = await renderLitePage(data);

  // Fonts: the page's own (docs/FUNNELS.md "Page fonts"), else the app's Geist (a serif page uses the device's serif).
  const theme = pageFonts(content.theme);
  // Forms with fonts of their own (a theme font that isn't the page's) get theirs here too: forms add no Google link.
  const pageFamilies = new Set([content.theme.bodyFont, content.theme.headingFont].map((f) => googleFontFamily(f)).filter(Boolean));
  const formFamilies = Object.values(forms ?? {}).flatMap((f) => [f?.settings.theme?.font, f?.settings.theme?.headingFont].map((v) => googleFontFamily(v)));
  const formHrefs = [...new Set(formFamilies.filter((f): f is string => !!f && !pageFamilies.has(f)))].map(googleFontHref);
  const hrefs = [...theme.hrefs, ...(!theme.body && content.theme.font !== "serif" ? [GEIST] : []), ...formHrefs];
  const fonts = hrefs.length ? await selfHostedFonts(hrefs, mergeChars(pageCharacters(`<body>${rendered.html}</body>`), LATIN_LETTERS)) : null;
  const fontTags = fonts
    ? `${fonts.preload ? `<link rel="preload" as="font" type="font/woff2" href="${esc(fonts.preload)}" crossorigin>` : ""}<style data-asr-fonts>${fonts.css}</style>`
    : hrefs.map((h) => `<link rel="stylesheet" href="${esc(`${h}&display=swap`)}">`).join("");
  const hints = rendered.hints.filter((h) => /^https:\/\//.test(h) && !(fonts && /fonts\.(?:googleapis|gstatic)\.com/.test(h)));

  const { seo } = content;
  const title = seo.title || `${page.title} · ${page.businessName}`;
  const image = seo.image?.trim();
  const description = seo.description?.trim();
  const meta = [
    `<title>${esc(title)}</title>`,
    description ? `<meta name="description" content="${esc(description)}">` : "",
    `<meta property="og:title" content="${esc(seo.title || page.title)}">`,
    description ? `<meta property="og:description" content="${esc(description)}">` : "",
    image ? `<meta property="og:image" content="${esc(image)}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${esc(image)}">` : "",
    seo.noindex || input.noindex ? '<meta name="robots" content="noindex, follow">' : "",
    input.appHost ? "" : '<link rel="icon" href="/site-icon">',
  ].join("");
  const tracker = trackerCode(input.cached ? {} : (input.fields ?? {}), { pageToken: pageEventToken(page.id), lead: tracking.lead, names: tracking.names });
  const formsScript = page.content.sections.some((s) => s.type === "code") || usesFormsScript(JSON.stringify(page.content.root ?? page.content.sections));
  // The page tree's style sheet (docs/FUNNELS.md "Page builder"), made here so the page's script doesn't carry its code.
  const treeStyle = content.root ? treeCss(content.root) : "";
  const head = [
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    meta,
    hints.map((h) => `<link rel="preconnect" href="${esc(h)}" crossorigin>`).join(""),
    `<link rel="modulepreload" href="${PAGE_LITE_SCRIPT}">`,
    PAGE_LITE_PRELOAD.map((c) => `<link rel="modulepreload" href="${c}">`).join(""),
    fontTags,
    `<style>${PAGE_LITE_CSS}</style>`,
    treeStyle ? `<style data-asr-tree>${treeStyle}</style>` : "",
    `<script data-asr-tracker>${tracker}</script>`,
    `<script type="module" src="${PAGE_LITE_SCRIPT}"></script>`,
  ].join("");
  const body = [
    tracking.head ? `<div hidden>${tracking.head}</div>` : "",
    `<div id="asr-page">${rendered.html}</div>`,
    `<script id="asr-page-data" type="application/json">${scriptJson({ data, dynamic: rendered.dynamic })}</script>`,
    // "#popup:<form id>" buttons and custom code sections use the forms script (docs/CUSTOM-PAGES.md).
    formsScript ? '<script src="/forms.js" defer></script>' : "",
    tracking.body ? `<div hidden>${tracking.body}</div>` : "",
  ].join("");
  return `<!DOCTYPE html><html lang="en"><head>${head}</head><body class="min-h-screen font-sans antialiased">${body}</body></html>`;
}

/**
 * The Meta Pixel loads on every published page with a dataset, head / body code only on the client's own verified domain
 * (docs/FUNNELS.md "Tracking"). A
 * thank-you page reached after a payment also fires the browser Purchase / Subscribe / StartTrial with the server
 * event's id, so Meta counts it once. As in PublishedPageBody.
 */
async function loadTracking(subAccountId: string, pageId: string, content: { headCode?: string; bodyCode?: string }, thankYou: string | null, clientDomain: boolean) {
  const [t, paid] = await Promise.all([
    withAnon(getDatabase(), (tx) => publishedPageTracking(tx, pageId)).catch(() => null),
    thankYou ? thankYouPixelEvent((fn) => withService(getDatabase(), fn), thankYou, subAccountId).catch(() => null) : null,
  ]);
  const events: BrowserPixelEvent[] = paid ? [paid] : [];
  return { ...buildTrackingParts(t, content, events, { pixelOnly: !clientDomain }), lead: t?.lead !== false, names: t?.names };
}

const mergeChars = (a: string, b: string) => [...new Set([...a, ...b])].sort((x, y) => x.codePointAt(0)! - y.codePointAt(0)!).join("");
