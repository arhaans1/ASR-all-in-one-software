import { getPage, usesFormsScript } from "@asr/core";
import type { Metadata } from "next";
import Link from "next/link";
import Script from "next/script";
import { notFound, redirect } from "next/navigation";
import { PageRenderer } from "@/components/page/page-renderer";
import { loadPageCheckouts, loadPageProducts } from "@/lib/page-checkouts";
import { loadPageCalendars, loadPageForms } from "@/lib/page-forms";
import { asUser, requireModule } from "@/lib/session";

type Params = Promise<{ subAccountId: string; pageId: string }>;

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Preview", robots: { index: false, follow: false } };

/**
 * The saved draft of a builder page, as visitors would see it once published. Signed in only, read
 * with the person's own session (RLS), outside the app frame. Website (HTML) pages preview in their editor.
 */
export default async function PagePreview({ params }: { params: Params }) {
  const { subAccountId, pageId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!/^[0-9a-f-]{36}$/i.test(pageId)) notFound();
  const page = await asUser((tx) => getPage(tx, subAccountId, pageId));
  if (!page) notFound();
  const editor = `/s/${subAccountId}/pages/${pageId}`;
  if (page.content.html !== undefined) redirect(editor);
  const [forms, calendars, checkouts, products] = await Promise.all([loadPageForms(subAccountId, page.content), loadPageCalendars(subAccountId, page.content), loadPageCheckouts(subAccountId, page.content), loadPageProducts(subAccountId, page.content)]);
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
      <PageRenderer content={page.content} businessName={ctx.subAccount.name} forms={forms} calendars={calendars} checkouts={checkouts} products={products} />
      {page.content.sections.some((s) => s.type === "code") || usesFormsScript(JSON.stringify(page.content.sections)) ? <Script src="/forms.js" strategy="afterInteractive" /> : null}
    </>
  );
}
