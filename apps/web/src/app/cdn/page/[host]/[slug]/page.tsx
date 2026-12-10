import { BOOKING_PAGE_REVALIDATE, domainCacheTag, getPublishedPage, isRouteHost, PUBLIC_PAGE_REVALIDATE, resolveDomain, siteCacheTag } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { pageMetadata, PublishedPageBody } from "@/components/page/published-page";
import { tagPublicRender } from "@/lib/public-cache";

// The edge-cached copy of a built page on a client's own domain (docs/FUNNELS.md "Speed"). force-static: nothing here
// reads the request (the root layout's cookies read as empty), so every visitor gets the same HTML.
export const dynamic = "force-static";
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

type Params = Promise<{ host: string; slug: string }>;

const load = cache(async (rawHost: string, slug: string) => {
  const host = decodeURIComponent(rawHost).toLowerCase();
  if (!isRouteHost(host) || !/^[a-z0-9-]{1,64}$/.test(slug)) return { host, found: null };
  const found = await withAnon(getDatabase(), async (tx) => {
    const site = await resolveDomain(tx, host);
    if (!site) return null;
    return { subAccountId: site.subAccountId, page: await getPublishedPage(tx, site.subAccountId, slug) };
  });
  return { host, found };
});

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { host, slug } = await params;
  const { found } = await load(host, slug);
  return found?.page ? pageMetadata(found.page, false) : {};
}

/**
 * A page built from sections on its client's own domain, the same for every visitor, so it comes from the edge cache near
 * them without running a function. Only the proxy sends visits here (it refuses /cdn/ addresses asked for directly), for
 * a host it found the page on. Booking pages refresh their busy times every minute (and on every booking); split tests,
 * thank-you pages and watch links are rendered per visit by /p.
 */
export default async function CachedPublicPage({ params }: { params: Params }) {
  const p = await params;
  const { host, found } = await load(p.host, p.slug);
  const page = found?.page;
  const booking = !!page && page.content.sections.some((s) => s.type === "booking");
  await tagPublicRender([domainCacheTag(host), ...(found ? [siteCacheTag(found.subAccountId)] : [])], !page ? 300 : booking ? BOOKING_PAGE_REVALIDATE : PUBLIC_PAGE_REVALIDATE);
  if (!found || !page || page.content.html) notFound();
  return <PublishedPageBody subAccountId={found.subAccountId} page={{ ...page, abVariant: null }} thankYou={null} cached />;
}
