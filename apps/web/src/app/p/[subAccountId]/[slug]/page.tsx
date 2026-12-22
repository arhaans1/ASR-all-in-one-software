import { CONTACT_LINK_PARAM, decodeFields, getPublishedPageForVisitor, openVslWatch, THANK_YOU_PARAM, TRACKING_HEADER, VSL_WATCH_PARAM } from "@asr/core";
import { pageSlugRedirect } from "@asr/core/domains";
import { getDatabase, withAnon, withService, type UserTx } from "@asr/db";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { cache } from "react";
import { pageMetadata, PublishedPageBody } from "@/components/page/published-page";
import { onClientDomain } from "@/lib/cdn-internal";
import { isAppHost, requestHost } from "@/lib/hosts";
import { pagesOrigin } from "@/lib/pages-origin";
import { SITE_IFRAME_SANDBOX } from "@/lib/site-html";
import { vslClient, vslCookies } from "@/lib/vsl-pass";
import { unlockedContent, unlockedPlayer } from "@/lib/vsl-reveal";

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
    // With a pages host, /site answers with the shell (its own frame inside); its headers sandbox the page otherwise.
    return <iframe src={`/site/${subAccountId}/${slug}${qs ? `?${qs}` : ""}`} title={page.title} sandbox={pagesOrigin() ? undefined : SITE_IFRAME_SANDBOX} className="fixed inset-0 h-full w-full border-0" />;
  }
  // A paid VSL watch page: the buyer (thank-you reference after paying, 24 hours) or their own watch link (?v=) may play
  // it. With access, the token is swapped for the watch pass at /api/vsl/pass (this page can't set cookies) and the
  // browser comes back here without it; later visits open from the pass (lib/vsl-pass.ts).
  const watch = typeof query[VSL_WATCH_PARAM] === "string" ? (query[VSL_WATCH_PARAM] as string) : null;
  const thankYouParam = typeof ref === "string" ? ref : null;
  const player = page.content.sections.find((s) => s.type === "vsl_watch");
  const h = await headers();
  const host = requestHost(h);
  const kept = player ? vslCookies(h.get("cookie")) : null;
  const run = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);
  const vsl = player ? await openVslWatch(run, page.id, { watch, thankYou: thankYouParam, pass: kept?.pass, host }).catch(() => null) : null;
  if (vsl && vsl.source !== "pass") {
    const pass = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (typeof v === "string") pass.set(k, v);
    pass.set("s", subAccountId);
    pass.set("p", slug);
    redirect(`/api/vsl/pass?${pass.toString()}`);
  }
  const clientDomain = onClientDomain(h, subAccountId);
  const thankYou = thankYouParam ?? kept?.thankYou ?? null;
  // Unlocked already (this visit or another device): the whole page, the buyer's links and the player's own button. Until
  // then the page has none of them (PublishedPageBody withholds them; /api/vsl/watch sends them once it unlocks).
  const opts = vsl ? { subAccountId, clientDomain, contactId: vsl.contactId, host } : null;
  const open = vsl?.unlocked && opts ? await Promise.all([unlockedContent(page.content, opts), unlockedPlayer(page.content, opts)]) : null;
  const shown = open ? { ...page, content: open[0] } : page;
  return <PublishedPageBody subAccountId={subAccountId} page={shown} thankYou={thankYou} vsl={vsl ? vslClient(page.id, vsl, open?.[1] ?? null, { subAccountId, slug }) : null} />;
}

