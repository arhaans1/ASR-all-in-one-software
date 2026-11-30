import { getPage, listForms } from "@asr/core";
import { loadPageForms } from "@/lib/page-forms";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asUser, requireModule } from "@/lib/session";
import { requestOrigin } from "@/lib/actions";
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
  const formList = await asUser((tx) => listForms(tx, subAccountId));
  const forms = await loadPageForms(subAccountId, page.content, formList.map((f) => f.id));
  const inSync = page.publishedContent !== null && JSON.stringify(page.publishedContent) === JSON.stringify(page.content);

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <Link href={`/s/${subAccountId}/pages`} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
          <ArrowLeft className="size-4" /> Pages
        </Link>
        <h1 className="text-lg font-semibold tracking-tight text-ink">{page.title}</h1>
        <span className="text-sm text-muted">/{page.slug}</span>
      </div>
      <PageEditor
        key={page.updatedAt.toISOString()}
        subAccountId={subAccountId}
        pageId={page.id}
        initial={page.content}
        businessName={ctx.subAccount.name}
        published={{ at: page.publishedAt?.toISOString() ?? null, inSync }}
        liveUrl={`${await requestOrigin()}/p/${subAccountId}/${page.slug}`}
        title={page.title}
        slug={page.slug}
        forms={forms}
        formOptions={formList.map((f) => ({ id: f.id, name: f.name }))}
      />
    </>
  );
}
