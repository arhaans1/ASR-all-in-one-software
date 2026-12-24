import { clientPageUrl, calendarChoices, canManage, formChoices, getAccountBrandKit, getDraftSiteChrome, getPage, pagePlace, listGlobalNodes, listGlobalSections, listSectionTemplates, productChoices, siteFormPath, visibleModules, watchPageBookDelay, type BrandKit, type GlobalSection } from "@asr/core";
import { loadPageCheckouts } from "@/lib/page-checkouts";
import { loadPageCalendars, loadPageForms, loadPageReviews } from "@/lib/page-forms";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { audienceOrigins } from "@/lib/audience-origin";
import { readContentV2, treeStamp } from "@asr/core/page-tree/ops";
import { HtmlPageEditor } from "./html-page-editor";
import { PageEditor } from "./page-editor";
import { PageBuilder } from "./builder/builder";
import { PageAiChat } from "@/components/ai-builder/page-ai-chat";

/**
 * The page builder (docs/FUNNELS.md "Page builder") or the classic section editor. `?builder=new` / `?builder=classic`
 * choose for one visit; otherwise PAGE_BUILDER decides: "all", "off", or a comma-separated list of client account ids.
 */
/**
 * Which editor opens (docs/FUNNELS.md "The builder (editor)"): the builder, unless `?builder=classic`, or `PAGE_BUILDER`
 * is "off" (everyone gets the classic editor) or lists client account ids (only those get the builder).
 */
function builderChosen(subAccountId: string, choice: string | string[] | undefined): boolean {
  if (choice === "classic") return false;
  if (choice === "new") return true;
  const flag = (process.env.PAGE_BUILDER ?? "").trim();
  if (!flag || flag === "all") return true;
  if (flag === "off") return false;
  return flag.split(",").map((s) => s.trim()).includes(subAccountId);
}


// The title (generateMetadata) and the editor share one load of the page.
const loadPage = cache((subAccountId: string, pageId: string) => asUser((tx) => getPage(tx, subAccountId, pageId)));

export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string; pageId: string }> }) {
  const { subAccountId, pageId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(pageId)) return {};
  const page = await loadPage(subAccountId, pageId).catch(() => null);
  return { title: page ? `Edit ${page.title}` : "Page" };
}

export default async function EditPage({ params, searchParams }: { params: Promise<{ subAccountId: string; pageId: string }>; searchParams: Promise<{ builder?: string | string[] }> }) {
  const { subAccountId, pageId } = await params;
  const builder = builderChosen(subAccountId, (await searchParams).builder);
  const validId = /^[0-9a-f-]{36}$/i.test(pageId);
  const pageLoad = startLoading(validId ? loadPage(subAccountId, pageId) : Promise.resolve(null));
  // The pickers' forms and calendars load alongside the page (they don't depend on it). Calendars are used only if this
  // person may see them; row-level security applies to both.
  const choicesLoad = startLoading(
    validId
      ? asUser(async (tx) => ({
          formList: await formChoices(tx, subAccountId),
          calendarList: await calendarChoices(tx, subAccountId),
          productList: await productChoices(tx, subAccountId),
          kit: (await getAccountBrandKit(tx, subAccountId)) as BrandKit | null,
          globals: await listGlobalSections(tx, subAccountId),
          templates: builder ? await listSectionTemplates(tx, subAccountId) : [],
          globalNodes: builder ? await listGlobalNodes(tx, subAccountId) : [],
        }))
      : Promise.resolve({ formList: [], calendarList: [], productList: [] as { id: string; name: string }[], kit: null as BrandKit | null, globals: [] as GlobalSection[], templates: [], globalNodes: [] }),
  );
  const ctx = await requireModule(subAccountId, "funnels");
  if (!validId) notFound();
  const page = await pageLoad();
  if (!page) notFound();
  const header = (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
      <Link href={`/s/${subAccountId}/pages`} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Pages
      </Link>
      <h1 className="text-lg font-semibold tracking-tight text-ink">{page.title}</h1>
      <span className="text-sm text-muted">/{page.slug}</span>
    </div>
  );
  const inSync = page.liveInSync;
  const liveUrl = clientPageUrl(await audienceOrigins(subAccountId), subAccountId, page.slug);
  if (page.content.html !== undefined) {
    return (
      <>
        {header}
        <HtmlPageEditor
          key={page.updatedAt.toISOString()}
          subAccountId={subAccountId}
          pageId={page.id}
          initial={page.content.html}
          published={{ at: page.publishedAt?.toISOString() ?? null, inSync }}
          liveUrl={liveUrl}
          formAction={siteFormPath(page.id)}
          title={page.title}
          slug={page.slug}
        />
        {/* W2's AI chat, shown in the HTML editor's "Ask AI" panel (#page-ai-slot); outside the keyed editor so it survives a reload. */}
        <PageAiChat subAccountId={subAccountId} pageId={page.id} />
      </>
    );
  }
  const canCalendars = canManage(ctx.level) || visibleModules(ctx.level, ctx.modules).some((m) => m.key === "calendars");
  // Pickers need only each form's and calendar's id and name (same rows and order as the full lists).
  const choices = await choicesLoad();
  const formList = choices.formList;
  const calendarList = canCalendars ? choices.calendarList : [];
  const productList = choices.productList;
  // A funnel's watch page: its "Book your call" delay is the funnel's one stored value.
  const hasWatch = page.content.sections.some((s) => s.type === "vsl_watch");
  const [forms, calendars, checkouts, reviews, bookDelay] = await Promise.all([
    loadPageForms(subAccountId, page.content, formList.map((f) => f.id)),
    loadPageCalendars(subAccountId, page.content, calendarList.map((c) => c.id)),
    loadPageCheckouts(subAccountId, page.content, productList.map((p) => p.id)),
    loadPageReviews(subAccountId, page.content, true),
    hasWatch ? asUser((tx) => watchPageBookDelay(tx, subAccountId, page.id)) : Promise.resolve(null),
  ]);

  if (builder) {
    const initialTree = readContentV2(page.content);
    // A page of a website: the site's draft menu and footer around the canvas (null otherwise).
    // Where the page lives (its website or funnel) for the breadcrumb, page switcher and Pages panel.
    const [siteChrome, place] = await Promise.all([
      asUser((tx) => getDraftSiteChrome(tx, subAccountId, page.id, { base: `/p/${subAccountId}` })).catch(() => null),
      asUser((tx) => pagePlace(tx, subAccountId, page.id)).catch(() => null),
    ]);
    return (
      <>
        <PageBuilder
          key={page.updatedAt.toISOString()}
          subAccountId={subAccountId}
          pageId={page.id}
          initial={initialTree}
          stamp={treeStamp(initialTree.root)}
          businessName={ctx.subAccount.name}
          published={{ at: page.publishedAt?.toISOString() ?? null, inSync }}
          liveUrl={liveUrl}
          title={page.title}
          slug={page.slug}
          forms={forms}
          formOptions={formList.map((f) => ({ id: f.id, name: f.name }))}
          calendars={calendars}
          reviews={reviews}
          calendarOptions={calendarList.map((c) => ({ id: c.id, name: c.name }))}
          checkouts={checkouts}
          productOptions={productList}
          brandColors={choices.kit?.colors ?? []}
          bookDelay={bookDelay}
          globals={choices.globals.map((g) => ({ id: g.id, name: g.name, label: g.label, section: g.section, pageCount: g.pageCount }))}
          templates={choices.templates.map((t) => ({ id: t.id, name: t.name, label: t.label, node: t.node }))}
          globalNodes={choices.globalNodes.map((g) => ({ id: g.id, name: g.name, label: g.label, node: g.node, pageCount: g.pageCount }))}
          classicHref={`/s/${subAccountId}/pages/${page.id}?builder=classic`}
          siteChrome={siteChrome}
          place={place}
        />
        {/* W2's AI chat, shown in the builder's AI panel (#builder-ai-slot); outside the keyed builder so it survives a reload. */}
        <PageAiChat subAccountId={subAccountId} pageId={page.id} />
      </>
    );
  }

  return (
    <>
      {header}
      {page.contentIssues.length > 0 && (
        <div role="alert" className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
          <p className="font-medium">Part of this page couldn&apos;t be read.</p>
          <ul className="mt-1 list-disc pl-5">
            {page.contentIssues.map((issue) => <li key={issue}>{issue}</li>)}
          </ul>
          <p className="mt-1">Your next change saves the page without those parts.</p>
        </div>
      )}
      <PageEditor
        key={page.updatedAt.toISOString()}
        subAccountId={subAccountId}
        pageId={page.id}
        initial={page.content}
        businessName={ctx.subAccount.name}
        published={{ at: page.publishedAt?.toISOString() ?? null, inSync }}
        liveUrl={liveUrl}
        title={page.title}
        slug={page.slug}
        forms={forms}
        formOptions={formList.map((f) => ({ id: f.id, name: f.name }))}
        calendars={calendars}
        reviews={reviews}
        calendarOptions={calendarList.map((c) => ({ id: c.id, name: c.name }))}
        checkouts={checkouts}
        productOptions={productList}
        brandColors={choices.kit?.colors ?? []}
        bookDelay={bookDelay}
        globals={choices.globals.map((g) => ({ id: g.id, name: g.name, label: g.label, section: g.section, pageCount: g.pageCount }))}
      />
    </>
  );
}
