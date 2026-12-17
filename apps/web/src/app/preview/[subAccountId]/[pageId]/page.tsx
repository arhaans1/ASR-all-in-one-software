import { asBuilderContent, getDraftSiteChrome, getPage, previewPage, SAMPLE_ORDER, usesFormsScript, verifyPagePreviewToken, vslButtonHtml, vslPreviewOf, vslWatchPreview, type PageContent } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { Metadata } from "next";
import { IntentLink as Link } from "@/components/intent-link";
import Script from "next/script";
import { notFound, redirect } from "next/navigation";
import { treeCss } from "@asr/core/page-tree/style";
import { PageRenderer } from "@/components/page/page-renderer";
import { SiteFooter, SiteHeader } from "@/components/site-chrome";
import { loadPageCheckouts } from "@/lib/page-checkouts";
import { loadPageCalendars, loadPageForms, loadPageReviews } from "@/lib/page-forms";
import { asUser, requireModule } from "@/lib/session";

type Params = Promise<{ subAccountId: string; pageId: string }>;

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Preview", robots: { index: false, follow: false } };

/**
 * The saved draft of a builder page, as visitors would see it once published. Signed in only, read
 * with the person's own session (RLS), outside the app frame. Website (HTML) pages preview in their editor.
 * A Paid VSL watch page plays its locked video here without paying, counted in the browser only (nothing saved).
 */
export default async function PagePreview({ params, searchParams }: { params: Params; searchParams: Promise<{ pt?: string | string[] }> }) {
  const { subAccountId, pageId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(pageId) || !/^[0-9a-f-]{36}$/i.test(subAccountId)) notFound();
  const pt = (await searchParams).pt;
  // A signed preview link (docs/FUNNELS.md "Preview links"): no sign-in, this page only, until it expires.
  if (typeof pt === "string" && pt) return <LinkPreview subAccountId={subAccountId} pageId={pageId} token={pt} />;
  const ctx = await requireModule(subAccountId, "funnels");
  const found = await asUser(async (tx) => {
    const p = await getPage(tx, subAccountId, pageId);
    if (!p || p.content.html !== undefined) return { page: p, vsl: null, chrome: null };
    // A website's page shows the site's draft header menu and footer, as it will once both are published.
    const chrome = p.websiteId ? await getDraftSiteChrome(tx, subAccountId, pageId, { base: `/p/${subAccountId}` }).catch(() => null) : null;
    return { page: p, vsl: await vslWatchPreview(tx, subAccountId, pageId, p.content), chrome };
  });
  if (!found.page) notFound();
  const editor = `/s/${subAccountId}/pages/${pageId}`;
  if (found.page.content.html !== undefined) redirect(editor);
  // Drawn exactly as the builder draws it (docs/FUNNELS.md "Same as the builder"): a v1 page as its tree of blocks.
  const page = { ...found.page, content: asBuilderContent(found.vsl ? found.vsl.content : found.page.content) };
  const vsl = found.vsl ? { pageId, token: "", firstName: "", watched: 0, position: 0, unlockSeconds: found.vsl.unlockSeconds, unlocked: found.vsl.unlockSeconds === 0, preview: true, ...previewPlayer(page.content) } : null;
  const [forms, calendars, checkouts, reviews] = await Promise.all([loadPageForms(subAccountId, page.content), loadPageCalendars(subAccountId, page.content), loadPageCheckouts(subAccountId, page.content), loadPageReviews(subAccountId, page.content)]);
  return (
    <>
      <div role="status" className="sticky top-0 z-50 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-zinc-900 px-4 py-2 text-center text-sm text-white">
        <span>
          Preview of your draft{page.publishedAt ? "" : " (not published yet)"}. Forms, bookings and order forms here are real.
        </span>
        <Link href={editor} className="font-medium underline underline-offset-2">
          Back to editor
        </Link>
      </div>
      {found.chrome ? <SiteHeader chrome={found.chrome} /> : null}
      <PageRenderer content={page.content} businessName={ctx.subAccount.name} forms={forms} calendars={calendars} checkouts={checkouts} reviews={reviews} vsl={vsl} order={SAMPLE_ORDER} treeStyle={page.content.root ? treeCss(page.content.root) : null} plainFooter={!found.chrome} />
      {found.chrome ? <SiteFooter chrome={found.chrome} /> : null}
      {page.content.sections.some((s) => s.type === "code") || usesFormsScript(JSON.stringify(page.content.root ?? page.content.sections)) ? <Script src="/forms.js" strategy="afterInteractive" /> : null}
    </>
  );
}

/** The draft as a signed preview link shows it: read by the trusted server step once the link checks out. */
async function LinkPreview({ subAccountId, pageId, token }: { subAccountId: string; pageId: string; token: string }) {
  if (!verifyPagePreviewToken(token, pageId)) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f6f6f8] p-6 text-center text-[#0b0b10]">
        <div className="max-w-sm rounded-3xl bg-white p-8 shadow-sm ring-1 ring-black/5">
          <h1 className="text-xl font-bold">This preview link has expired</h1>
          <p className="mt-2 text-[15px] text-black/60">Ask the team for a new link (they make one with get_preview_link).</p>
        </div>
      </main>
    );
  }
  const found = await withService(getDatabase(), (tx) => previewPage(tx, subAccountId, pageId)).catch(() => null);
  if (!found) notFound();
  // Website (HTML) pages are whole documents: served as written, in the same sandbox as when published.
  if (found.content.html !== undefined) redirect(`/preview/${subAccountId}/${pageId}/html?pt=${encodeURIComponent(token)}`);
  const v = vslPreviewOf(found.content, found.funnel);
  const content = v ? v.content : found.content;
  const vsl = v ? { pageId, token: "", firstName: "", watched: 0, position: 0, unlockSeconds: v.unlockSeconds, unlocked: v.unlockSeconds === 0, preview: true, ...previewPlayer(content) } : null;
  const [forms, calendars, checkouts, reviews] = await Promise.all([loadPageForms(subAccountId, content), loadPageCalendars(subAccountId, content), loadPageCheckouts(subAccountId, content), loadPageReviews(subAccountId, content)]);
  return (
    <>
      <div role="status" className="sticky top-0 z-50 bg-zinc-900 px-4 py-2 text-center text-sm text-white">
        Preview of &ldquo;{found.title}&rdquo;{found.publishedAt ? "" : " (not published yet)"}. Forms, bookings and order forms here are real.
      </div>
      <PageRenderer content={content} businessName={found.businessName} forms={forms} calendars={calendars} checkouts={checkouts} reviews={reviews} vsl={vsl} treeStyle={content.root ? treeCss(content.root) : null} />
      {content.sections.some((s) => s.type === "code") || usesFormsScript(JSON.stringify(content.root ?? content.sections)) ? <Script src="/forms.js" strategy="afterInteractive" /> : null}
    </>
  );
}

/**
 * The preview's "Book your call": the page's own link and the player's own button (cleaned on the server as for buyers,
 * docs/FUNNELS.md "Your own Book button"). The draft's parts hidden until the video unlocks show once the preview's own
 * count unlocks it.
 */
function previewPlayer(content: PageContent): { bookHref: string | null; buttonHtml: string | null } {
  const player = content.sections.find((s) => s.type === "vsl_watch");
  if (!player || player.type !== "vsl_watch") return { bookHref: null, buttonHtml: null };
  const href = player.ctaHref || null;
  return { bookHref: href, buttonHtml: vslButtonHtml(player.unlockButtonHtml, href) };
}
