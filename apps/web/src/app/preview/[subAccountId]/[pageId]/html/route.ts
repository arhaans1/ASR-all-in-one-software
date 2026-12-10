import { FORMS_SCRIPT_TAG, previewPage, renderSiteHtml, usesFormsScript, verifyPagePreviewToken } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { siteHeaders } from "@/lib/site-html";

export const dynamic = "force-dynamic";

const page = (status: number, text: string) =>
  new Response(`<!doctype html><meta name="robots" content="noindex"><title>Preview</title><p style="font:16px system-ui;margin:3rem auto;max-width:28rem;text-align:center">${text}</p>`, { status, headers: siteHeaders() });

/**
 * A website (HTML) page's saved draft for a signed preview link (docs/FUNNELS.md "Preview links"): served as written,
 * in the same sandbox as the published page, kept out of search results. No tracking is added (it isn't a visit).
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; pageId: string }> }) {
  const { subAccountId, pageId } = await params;
  const token = new URL(request.url).searchParams.get("pt");
  if (!/^[0-9a-f-]{36}$/i.test(pageId) || !verifyPagePreviewToken(token, pageId)) return page(403, "This preview link has expired. Ask the team for a new one.");
  const found = await withService(getDatabase(), (tx) => previewPage(tx, subAccountId, pageId)).catch(() => null);
  if (!found?.content.html) return page(404, "This page isn't available.");
  let html = renderSiteHtml(found.content.html, found.id);
  const extra = `<meta name="robots" content="noindex">${usesFormsScript(found.content.html) ? FORMS_SCRIPT_TAG : ""}`;
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  html = head ? html.slice(0, head.index + head[0].length) + extra + html.slice(head.index + head[0].length) : extra + html;
  return new Response(html, { headers: siteHeaders({ "x-robots-tag": "noindex" }) });
}
