import { getPublishedPage, renderSiteHtml } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { siteHeaders } from "@/lib/site-html";

export const dynamic = "force-dynamic";

/** A published website page (a whole HTML document), served as written inside a sandbox. */
export async function GET(_request: Request, { params }: { params: Promise<{ subAccountId: string; slug: string }> }) {
  const { subAccountId, slug } = await params;
  const page = await withAnon(getDatabase(), (tx) => getPublishedPage(tx, subAccountId, slug)).catch(() => null);
  if (!page?.content.html) return new Response("<!doctype html><title>Not found</title><p>This page isn't available.</p>", { status: 404, headers: siteHeaders() });
  return new Response(renderSiteHtml(page.content.html, page.id), { headers: siteHeaders() });
}
