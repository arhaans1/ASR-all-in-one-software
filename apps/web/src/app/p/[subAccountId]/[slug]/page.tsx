import { CONTACT_LINK_PARAM, decodeFields, getPublishedPageForVisitor, openVslWatch, THANK_YOU_PARAM, TRACKING_HEADER, VSL_WATCH_PARAM } from "@asr/core";
import { pageSlugRedirect } from "@asr/core/domains";
import { getDatabase, withAnon, withService } from "@asr/db";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { pageMetadata, PublishedPageBody } from "@/components/page/published-page";
import { isAppHost, requestHost } from "@/lib/hosts";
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
  return pageMetadata(page, isAppHost(requestHost(await headers())));
}


export default async function PublicPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { subAccountId, slug } = await params;
  const query = await searchParams;
  const ref = query[THANK_YOU_PARAM];
  const page = await load(subAccountId, slug, await visitorId());
  if (!page) {
    // An old address (the proxy usually answers these first, with a 308).
    const to = await withAnon(getDatabase(), (tx) => pageSlugRedirect(tx, subAccountId, slug)).catch(() => null);
    if (to) permanentRedirect(`/p/${subAccountId}/${to}`);
    notFound();
  }
  // A website page that went live seconds ago (the proxy serves these raw from /site once it knows).
  if (page.content.html) {
    // The thank-you reference and the contact link (asr_c) go on to the page, as when the proxy serves it.
    const pass = new URLSearchParams();
    for (const k of [THANK_YOU_PARAM, CONTACT_LINK_PARAM]) if (typeof query[k] === "string") pass.set(k, query[k]);
    const qs = pass.toString();
    return <iframe src={`/site/${subAccountId}/${slug}${qs ? `?${qs}` : ""}`} title={page.title} sandbox={SITE_IFRAME_SANDBOX} className="fixed inset-0 h-full w-full border-0" />;
  }
  // A paid VSL watch page: the buyer (thank-you reference after paying) or their own watch link (?v=) may play it.
  const watch = query[VSL_WATCH_PARAM];
  const vsl = page.content.sections.some((s) => s.type === "vsl_watch")
    ? await openVslWatch((fn) => withService(getDatabase(), fn), page.id, { watch: typeof watch === "string" ? watch : null, thankYou: typeof ref === "string" ? ref : null }).catch(() => null)
    : null;
  return <PublishedPageBody subAccountId={subAccountId} page={page} thankYou={typeof ref === "string" ? ref : null} vsl={vsl ? { pageId: page.id, ...vsl } : null} />;
}

