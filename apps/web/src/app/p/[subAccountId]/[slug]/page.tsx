import { buildTrackingParts, getPublishedPage, publishedPageTracking } from "@asr/core";
import { pageSlugRedirect } from "@asr/core/domains";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { PageRenderer } from "@/components/page/page-renderer";
import { TrackerScript } from "@/components/tracker-script";
import { isOwnClientDomain, requestHost } from "@/lib/hosts";
import { loadPageCalendars, loadPageForms } from "@/lib/page-forms";
import { SITE_IFRAME_SANDBOX } from "@/lib/site-html";

type Params = Promise<{ subAccountId: string; slug: string }>;

export const dynamic = "force-dynamic"; // booking slots must be fresh

// Read as an anonymous visitor: only published content is reachable.
const load = cache((subAccountId: string, slug: string) => withAnon(getDatabase(), (tx) => getPublishedPage(tx, subAccountId, slug)));

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { subAccountId, slug } = await params;
  const page = await load(subAccountId, slug);
  if (!page) return {};
  return {
    title: { absolute: page.content.seo.title || `${page.title} · ${page.businessName}` },
    description: page.content.seo.description || undefined,
    openGraph: { title: page.content.seo.title || page.title, description: page.content.seo.description || undefined },
  };
}

export default async function PublicPage({ params }: { params: Params }) {
  const { subAccountId, slug } = await params;
  const page = await load(subAccountId, slug);
  if (!page) {
    // An old address (the proxy usually answers these first, with a 308).
    const to = await withAnon(getDatabase(), (tx) => pageSlugRedirect(tx, subAccountId, slug)).catch(() => null);
    if (to) permanentRedirect(`/p/${subAccountId}/${to}`);
    notFound();
  }
  // A website page that went live seconds ago (the proxy serves these raw from /site once it knows).
  if (page.content.html) {
    return <iframe src={`/site/${subAccountId}/${slug}`} title={page.title} sandbox={SITE_IFRAME_SANDBOX} className="fixed inset-0 h-full w-full border-0" />;
  }
  const [forms, calendars, tracking] = await Promise.all([loadPageForms(subAccountId, page.content), loadPageCalendars(subAccountId, page.content), loadTracking(subAccountId, page.id, page.content)]);
  return (
    <>
      <TrackerScript />
      {tracking.head && <div hidden suppressHydrationWarning dangerouslySetInnerHTML={{ __html: tracking.head }} />}
      <PageRenderer content={page.content} businessName={page.businessName} forms={forms} calendars={calendars} />
      {tracking.body && <div hidden suppressHydrationWarning dangerouslySetInnerHTML={{ __html: tracking.body }} />}
    </>
  );
}

/**
 * The Meta Pixel and head / body code run only on the client's own verified domain. On the app's
 * addresses (where people are signed in) built pages run no custom code: see docs/FUNNELS.md "Tracking".
 */
async function loadTracking(subAccountId: string, pageId: string, content: { headCode?: string; bodyCode?: string }) {
  const none = { head: "", body: "" };
  if (!(await isOwnClientDomain(requestHost(await headers()), subAccountId))) return none;
  const t = await withAnon(getDatabase(), (tx) => publishedPageTracking(tx, pageId)).catch(() => null);
  return buildTrackingParts(t, content);
}
