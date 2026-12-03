import { buildTrackingParts, decodeFields, usesFormsScript, getPublishedPageForVisitor, pageEventToken, publishedPageTracking, THANK_YOU_PARAM, thankYouPixelEvent, TRACKING_HEADER, type BrowserPixelEvent } from "@asr/core";
import { pageSlugRedirect } from "@asr/core/domains";
import { getDatabase, withAnon, withService } from "@asr/db";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Script from "next/script";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { PageRenderer } from "@/components/page/page-renderer";
import { TrackerScript } from "@/components/tracker-script";
import { isOwnClientDomain, requestHost } from "@/lib/hosts";
import { loadPageCalendars, loadPageForms } from "@/lib/page-forms";
import { SITE_IFRAME_SANDBOX } from "@/lib/site-html";

type Params = Promise<{ subAccountId: string; slug: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

export const dynamic = "force-dynamic"; // booking slots must be fresh

// Read as an anonymous visitor: only published content is reachable. A page with a running split test
// shows this visitor their variant (the proxy's first-party visitor id; none for robots and prefetches).
const load = cache((subAccountId: string, slug: string, visitorId: string | null) =>
  withAnon(getDatabase(), (tx) => getPublishedPageForVisitor(tx, subAccountId, slug, visitorId)),
);
const visitorId = async () => decodeFields((await headers()).get(TRACKING_HEADER)).visitor_id ?? null;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { subAccountId, slug } = await params;
  const page = await load(subAccountId, slug, await visitorId());
  if (!page) return {};
  return {
    title: { absolute: page.content.seo.title || `${page.title} · ${page.businessName}` },
    description: page.content.seo.description || undefined,
    openGraph: { title: page.content.seo.title || page.title, description: page.content.seo.description || undefined },
  };
}

export default async function PublicPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { subAccountId, slug } = await params;
  const ref = (await searchParams)[THANK_YOU_PARAM];
  const page = await load(subAccountId, slug, await visitorId());
  if (!page) {
    // An old address (the proxy usually answers these first, with a 308).
    const to = await withAnon(getDatabase(), (tx) => pageSlugRedirect(tx, subAccountId, slug)).catch(() => null);
    if (to) permanentRedirect(`/p/${subAccountId}/${to}`);
    notFound();
  }
  // A website page that went live seconds ago (the proxy serves these raw from /site once it knows).
  if (page.content.html) {
    return <iframe src={`/site/${subAccountId}/${slug}${typeof ref === "string" ? `?${THANK_YOU_PARAM}=${encodeURIComponent(ref)}` : ""}`} title={page.title} sandbox={SITE_IFRAME_SANDBOX} className="fixed inset-0 h-full w-full border-0" />;
  }
  const [forms, calendars, tracking] = await Promise.all([loadPageForms(subAccountId, page.content), loadPageCalendars(subAccountId, page.content), loadTracking(subAccountId, page.id, page.content, typeof ref === "string" ? ref : null)]);
  return (
    <>
      <TrackerScript pageToken={pageEventToken(page.id)} lead={tracking.lead} names={tracking.names} />
      {tracking.head && <div hidden suppressHydrationWarning dangerouslySetInnerHTML={{ __html: tracking.head }} />}
      <PageRenderer content={page.content} businessName={page.businessName} forms={forms} calendars={calendars} />
      {/* "#popup:<form id>" buttons and custom code sections use the forms script (docs/CUSTOM-PAGES.md). */}
      {page.content.sections.some((s) => s.type === "code") || usesFormsScript(JSON.stringify(page.content.sections)) ? <Script src="/forms.js" strategy="afterInteractive" /> : null}
      {tracking.body && <div hidden suppressHydrationWarning dangerouslySetInnerHTML={{ __html: tracking.body }} />}
    </>
  );
}

/**
 * The Meta Pixel and head / body code run only on the client's own verified domain. On the app's
 * addresses (where people are signed in) built pages run no custom code: see docs/FUNNELS.md "Tracking".
 * A thank-you page reached after a payment (?asr_ty=<signed reference>) also fires the browser
 * Purchase / Subscribe / StartTrial with the server event's id, so Meta counts it once.
 */
async function loadTracking(subAccountId: string, pageId: string, content: { headCode?: string; bodyCode?: string }, thankYou: string | null) {
  const none: { head: string; body: string; lead: boolean; names?: Record<string, string> } = { head: "", body: "", lead: true };
  if (!(await isOwnClientDomain(requestHost(await headers()), subAccountId))) return none;
  const [t, paid] = await Promise.all([
    withAnon(getDatabase(), (tx) => publishedPageTracking(tx, pageId)).catch(() => null),
    thankYou ? thankYouPixelEvent((fn) => withService(getDatabase(), fn), thankYou, subAccountId).catch(() => null) : null,
  ]);
  const events: BrowserPixelEvent[] = paid ? [paid] : [];
  return { ...buildTrackingParts(t, content, events), lead: t?.lead !== false, names: t?.names };
}
