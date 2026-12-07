import { calendarChoices, canManage, formChoices, getAccountBrandKit, getPage, listGlobalSections, productChoices, siteFormPath, visibleModules, type BrandKit, type GlobalSection } from "@asr/core";
import { loadPageCheckouts, loadPageProducts } from "@/lib/page-checkouts";
import { loadPageCalendars, loadPageForms } from "@/lib/page-forms";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { requestOrigin } from "@/lib/actions";
import { HtmlPageEditor } from "./html-page-editor";
import { PageEditor } from "./page-editor";

export const maxDuration = 300; // AI rewrites run as server actions on this page

// The title (generateMetadata) and the editor share one load of the page.
const loadPage = cache((subAccountId: string, pageId: string) => asUser((tx) => getPage(tx, subAccountId, pageId)));

export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string; pageId: string }> }) {
  const { subAccountId, pageId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(pageId)) return {};
  const page = await loadPage(subAccountId, pageId).catch(() => null);
  return { title: page ? `Edit ${page.title}` : "Page" };
}

export default async function EditPage({ params }: { params: Promise<{ subAccountId: string; pageId: string }> }) {
  const { subAccountId, pageId } = await params;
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
        }))
      : Promise.resolve({ formList: [], calendarList: [], productList: [] as { id: string; name: string }[], kit: null as BrandKit | null, globals: [] as GlobalSection[] }),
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
  const liveUrl = `${await requestOrigin()}/p/${subAccountId}/${page.slug}`;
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
      </>
    );
  }
  const canCalendars = canManage(ctx.level) || visibleModules(ctx.level, ctx.modules).some((m) => m.key === "calendars");
  // Pickers need only each form's and calendar's id and name (same rows and order as the full lists).
  const choices = await choicesLoad();
  const formList = choices.formList;
  const calendarList = canCalendars ? choices.calendarList : [];
  const productList = choices.productList;
  const [forms, calendars, checkouts, products] = await Promise.all([
    loadPageForms(subAccountId, page.content, formList.map((f) => f.id)),
    loadPageCalendars(subAccountId, page.content, calendarList.map((c) => c.id)),
    loadPageCheckouts(subAccountId, page.content, productList.map((p) => p.id)),
    loadPageProducts(subAccountId, page.content, productList.map((p) => p.id)),
  ]);

  return (
    <>
      {header}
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
        calendarOptions={calendarList.map((c) => ({ id: c.id, name: c.name }))}
        checkouts={checkouts}
        products={products}
        productOptions={productList}
        brandColors={choices.kit?.colors ?? []}
        globals={choices.globals.map((g) => ({ id: g.id, name: g.name, label: g.label, section: g.section, pageCount: g.pageCount }))}
      />
    </>
  );
}
