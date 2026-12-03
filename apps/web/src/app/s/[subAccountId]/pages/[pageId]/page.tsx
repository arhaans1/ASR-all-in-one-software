import { canManage, getPage, listCalendars, listForms, siteFormPath, visibleModules } from "@asr/core";
import { loadPageCalendars, loadPageForms } from "@/lib/page-forms";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asUser, requireModule } from "@/lib/session";
import { requestOrigin } from "@/lib/actions";
import { HtmlPageEditor } from "./html-page-editor";
import { PageEditor } from "./page-editor";

export const maxDuration = 300; // AI rewrites run as server actions on this page

export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string; pageId: string }> }) {
  const { subAccountId, pageId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(pageId)) return {};
  const page = await asUser((tx) => getPage(tx, subAccountId, pageId)).catch(() => null);
  return { title: page ? `Edit ${page.title}` : "Page" };
}

export default async function EditPage({ params }: { params: Promise<{ subAccountId: string; pageId: string }> }) {
  const { subAccountId, pageId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!/^[0-9a-f-]{36}$/i.test(pageId)) notFound();
  const page = await asUser((tx) => getPage(tx, subAccountId, pageId));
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
  const inSync = page.publishedContent !== null && JSON.stringify(page.publishedContent) === JSON.stringify(page.content);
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
  const { formList, calendarList } = await asUser(async (tx) => ({
    formList: await listForms(tx, subAccountId),
    calendarList: canCalendars ? await listCalendars(tx, subAccountId) : [],
  }));
  const [forms, calendars] = await Promise.all([
    loadPageForms(subAccountId, page.content, formList.map((f) => f.id)),
    loadPageCalendars(subAccountId, page.content, calendarList.map((c) => c.id)),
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
      />
    </>
  );
}
