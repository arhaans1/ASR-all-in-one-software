import { BOOKING_PAGE_REVALIDATE, getPublishedPage, pageAbRunning, PUBLIC_PAGE_REVALIDATE, siteCacheTag } from "@asr/core";
import { pageSlugRedirect } from "@asr/core/domains";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { pageMetadata, PublishedPageBody } from "@/components/page/published-page";
import { abScript } from "@/lib/edge-docs";
import { tagPublicRender } from "@/lib/public-cache";

// The edge-cached copy of a built page with an Order form section at its app address (/p/<account>/<slug>), the same
// for every visitor (docs/FUNNELS.md "Speed"). Light pages have their own copy (/cdn/p); this is for the pages whose
// checkout the Next.js app renders. No Meta Pixel or custom code on the app's addresses.
export const dynamic = "force-static";
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

type Params = Promise<{ subAccountId: string; slug: string }>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const load = cache(async (subAccountId: string, slug: string) => {
  if (!UUID.test(subAccountId) || !/^[a-z0-9-]{1,64}$/.test(slug)) return null;
  return withAnon(getDatabase(), async (tx) => {
    const page = await getPublishedPage(tx, subAccountId, slug);
    return page ? { ...page, ab: await pageAbRunning(tx, page.id) } : null;
  });
});

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { subAccountId, slug } = await params;
  const page = await load(subAccountId, slug);
  return page ? pageMetadata(page, true) : {};
}

export default async function CachedAppAddressPage({ params }: { params: Params }) {
  const { subAccountId, slug } = await params;
  const page = await load(subAccountId, slug);
  const booking = !!page && page.content.sections.some((s) => s.type === "booking");
  await tagPublicRender([siteCacheTag(subAccountId)], !page ? 300 : booking ? BOOKING_PAGE_REVALIDATE : PUBLIC_PAGE_REVALIDATE);
  if (!page) {
    // An address that just changed (the proxy keeps a page's kind for a few seconds; after that it answers the 308 itself).
    const to = UUID.test(subAccountId) ? await withAnon(getDatabase(), (tx) => pageSlugRedirect(tx, subAccountId, slug)) : null;
    if (to) permanentRedirect(`/p/${subAccountId}/${to}`);
    notFound();
  }
  if (page.content.html) notFound();
  return (
    <>
      {/* A running split test: this copy is the original; a visitor's first view moves them onto the proxy (lib/edge-docs.ts). */}
      {page.ab && <div hidden dangerouslySetInnerHTML={{ __html: abScript(`/p/${subAccountId}/${slug}`) }} />}
      <PublishedPageBody subAccountId={subAccountId} page={{ ...page, abVariant: null }} thankYou={null} cached appAddress />
    </>
  );
}
