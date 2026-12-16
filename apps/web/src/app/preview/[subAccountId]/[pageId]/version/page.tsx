import { asBuilderContent, listBuildCheckpoints, planRestore, readPageContent, SAMPLE_ORDER, usesFormsScript } from "@asr/core";
import type { Metadata } from "next";
import Script from "next/script";
import { notFound } from "next/navigation";
import { treeCss } from "@asr/core/page-tree/style";
import { PageRenderer } from "@/components/page/page-renderer";
import { loadPageCheckouts } from "@/lib/page-checkouts";
import { loadPageCalendars, loadPageForms, loadPageReviews } from "@/lib/page-forms";
import { asUser, requireModule } from "@/lib/session";

type Params = Promise<{ subAccountId: string; pageId: string }>;

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Version preview", robots: { index: false, follow: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A builder page as it was at one version of a Build with AI chat (docs/AI-BUILDER.md "Compare with previous"): the
 * draft that version kept for the page (v0: before the build). Signed in only, read with the person's own session
 * (RLS on the build's versions). Custom HTML pages are compared from their HTML in the builder itself.
 */
export default async function BuildVersionPreview({ params, searchParams }: { params: Params; searchParams: Promise<{ s?: string | string[]; v?: string | string[] }> }) {
  const { subAccountId, pageId } = await params;
  const { s, v } = await searchParams;
  const version = Number(v);
  if (!UUID.test(subAccountId) || !UUID.test(pageId) || typeof s !== "string" || !UUID.test(s) || !Number.isInteger(version) || version < 0) notFound();
  const ctx = await requireModule(subAccountId, "funnels");
  const stored = await asUser(async (tx) => {
    const checkpoints = await listBuildCheckpoints(tx, subAccountId, s);
    if (!checkpoints.length) return null;
    try {
      return planRestore(checkpoints, version).contents.get(pageId) ?? null;
    } catch {
      return null;
    }
  });
  if (!stored || stored.html !== undefined) notFound();
  // As the builder draws it (docs/FUNNELS.md "Same as the builder").
  const content = asBuilderContent(readPageContent(stored).content);
  const [forms, calendars, checkouts, reviews] = await Promise.all([
    loadPageForms(subAccountId, content),
    loadPageCalendars(subAccountId, content),
    loadPageCheckouts(subAccountId, content),
    loadPageReviews(subAccountId, content),
  ]);
  return (
    <>
      <div role="status" className="sticky top-0 z-50 bg-zinc-900 px-4 py-2 text-center text-sm text-white">
        Version v{version} of this page in the AI build. Forms, bookings and order forms here are real.
      </div>
      <PageRenderer
        content={content}
        businessName={ctx.subAccount.name}
        forms={forms}
        calendars={calendars}
        checkouts={checkouts}
        reviews={reviews}
        order={SAMPLE_ORDER}
        treeStyle={content.root ? treeCss(content.root) : null}
      />
      {content.sections.some((x) => x.type === "code") || usesFormsScript(JSON.stringify(content.root ?? content.sections)) ? <Script src="/forms.js" strategy="afterInteractive" /> : null}
    </>
  );
}
