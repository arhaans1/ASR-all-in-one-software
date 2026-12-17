import { buildTrackingParts, getPublishedPageForVisitor, pageEventToken, publishedPageTracking, thankYouOrder, thankYouPixelEvent, usesFormsScript, type BrowserPixelEvent } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Script from "next/script";
import { treeCss } from "@asr/core/page-tree/style";
import { PageRenderer } from "@/components/page/page-renderer";
import { loadSiteChrome, SiteFooter, SiteHeader } from "@/components/site-chrome";
import { TrackerScript } from "@/components/tracker-script";
import { onClientDomain } from "@/lib/cdn-internal";
import { loadPageCheckouts } from "@/lib/page-checkouts";
import { loadPageCalendars, loadPageForms, loadPageReviews } from "@/lib/page-forms";
import { loadPageImages } from "@/lib/site-page-html";
import { visitorContent } from "@/lib/vsl-reveal";
import type { VslWatchClient } from "./vsl-watch";

type PublishedPage = NonNullable<Awaited<ReturnType<typeof getPublishedPageForVisitor>>>;

/**
 * A published page built from sections, as visitors see it: the tracker, the sections, forms, calendars and tracking code,
 * and, for a page of a published website, the site's header menu and footer (docs/FUNNELS.md "Websites").
 */
export async function PublishedPageBody({ subAccountId, page: whole, thankYou, vsl = null, cached = false, appAddress = false }: { subAccountId: string; page: PublishedPage; thankYou: string | null; vsl?: VslWatchClient | null; cached?: boolean; appAddress?: boolean }) {
  // Parts hidden until the video unlocks, and the player's link and own button, only for a visitor whose video is
  // unlocked (docs/FUNNELS.md "Hide until the video unlocks"); everyone else (and every cached copy) gets their markers.
  const page = { ...whole, content: visitorContent(whole.content, vsl?.unlocked === true) };
  const usesForms = whole.content.sections.some((s) => s.type === "code") || usesFormsScript(JSON.stringify(whole.content.root ?? whole.content.sections));
  // On the client's own domain links in the site's menu are "/<slug>"; on the app's address "/p/<account>/<slug>".
  // A cached copy is on the client's domain (/cdn/page) unless it's an app address's copy (`appAddress`, /cdn/p-page).
  const clientDomain = !appAddress && (cached || onClientDomain(await headers(), subAccountId));
  const [forms, calendars, checkouts, reviews, tracking, order, images, chrome] = await Promise.all([
    loadPageForms(subAccountId, page.content),
    loadPageCalendars(subAccountId, page.content, [], page.afterBooking ?? null),
    loadPageCheckouts(subAccountId, page.content),
    loadPageReviews(subAccountId, page.content),
    loadTracking(subAccountId, page.id, page.content, thankYou, clientDomain),
    // The Order confirmation section (docs/FUNNELS.md): only a payment of this account, by its signed reference.
    thankYou && page.content.sections.some((s) => s.type === "orderConfirmation")
      ? thankYouOrder((fn) => withService(getDatabase(), fn), thankYou, subAccountId).catch(() => null)
      : null,
    loadPageImages(page.id),
    loadSiteChrome(page.id, subAccountId, !clientDomain),
  ]);
  return (
    <>
      <TrackerScript pageToken={pageEventToken(page.id)} lead={tracking.lead} names={tracking.names} cached={cached} />
      {tracking.head && <div hidden suppressHydrationWarning dangerouslySetInnerHTML={{ __html: tracking.head }} />}
      {chrome ? <SiteHeader chrome={chrome} /> : null}
      <PageRenderer content={page.content} businessName={page.businessName} forms={forms} calendars={calendars} checkouts={checkouts} reviews={reviews} vsl={vsl} order={order} images={images} treeStyle={page.content.root ? treeCss(page.content.root) : null} plainFooter={!chrome} />
      {chrome ? <SiteFooter chrome={chrome} /> : null}
      {/* "#popup:<form id>" buttons and custom code sections use the forms script (docs/CUSTOM-PAGES.md). */}
      {usesForms ? <Script src="/forms.js" strategy="afterInteractive" /> : null}
      {tracking.body && <div hidden suppressHydrationWarning dangerouslySetInnerHTML={{ __html: tracking.body }} />}
    </>
  );
}

/**
 * The Meta Pixel loads on every published page with a dataset; head / body code only on the client's own domain. On the
 * app's addresses (/p/…, where people are signed in) built pages run no custom code, only Meta's Pixel: see
 * docs/FUNNELS.md "Tracking". A thank-you page reached after a payment (?asr_ty=<signed reference>) also fires the browser
 * Purchase / Subscribe / StartTrial with the server event's id, so Meta counts it once, with the buyer for advanced matching.
 */
async function loadTracking(subAccountId: string, pageId: string, content: { headCode?: string; bodyCode?: string }, thankYou: string | null, clientDomain: boolean) {
  const [t, paid] = await Promise.all([
    withAnon(getDatabase(), (tx) => publishedPageTracking(tx, pageId)).catch(() => null),
    thankYou ? thankYouPixelEvent((fn) => withService(getDatabase(), fn), thankYou, subAccountId).catch(() => null) : null,
  ]);
  const events: BrowserPixelEvent[] = paid ? [paid] : [];
  return { ...buildTrackingParts(t, content, events, { pixelOnly: !clientDomain }), lead: t?.lead !== false, names: t?.names };
}

/** Search and share details (docs/FUNNELS.md "Site settings"); on a client's domain the tab icon is the domain's favicon. */
export function pageMetadata(page: { title: string; businessName: string; content: { seo: { title: string; description: string; image?: string; noindex?: boolean } } }, appHost: boolean): Metadata {
  const { seo } = page.content;
  const image = seo.image?.trim() || undefined;
  return {
    title: { absolute: seo.title || `${page.title} · ${page.businessName}` },
    description: seo.description || undefined,
    openGraph: { title: seo.title || page.title, description: seo.description || undefined, ...(image ? { images: [image] } : {}) },
    ...(image ? { twitter: { card: "summary_large_image", images: [image] } } : {}),
    ...(seo.noindex ? { robots: { index: false, follow: true } } : {}),
    ...(appHost ? {} : { icons: { icon: "/site-icon" } }),
  };
}
