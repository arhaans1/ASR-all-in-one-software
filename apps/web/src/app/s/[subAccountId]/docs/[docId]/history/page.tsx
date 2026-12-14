import { getDoc, getDocVersion, listDocVersions } from "@asr/core";
import { ArrowLeft, Bookmark } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import "@/components/docs/doc-prose.css";
import { ButtonLink, Input, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { docAccess } from "@/lib/docs";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { nameDocVersionAction, restoreDocVersionAction } from "../../actions";

export const metadata = { title: "Version history" };

const WHEN = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

/** A doc's versions (a snapshot per 10 minutes of each person's editing, plus named ones); preview and restore. */
export default async function DocHistoryPage({ params, searchParams }: { params: Promise<{ subAccountId: string; docId: string }>; searchParams: Promise<{ v?: string }> }) {
  const { subAccountId, docId } = await params;
  const { v } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(docId)) notFound();
  const load = startLoading(
    asUser(async (tx) => {
      const doc = await getDoc(tx, subAccountId, docId);
      if (!doc) return null;
      const versions = await listDocVersions(tx, subAccountId, docId);
      const pickedId = v && versions.some((x) => x.id === v) ? v : versions[0]?.id;
      return { doc, versions, picked: pickedId ? await getDocVersion(tx, subAccountId, docId, pickedId) : null };
    }),
  );
  const ctx = await requireModule(subAccountId, "docs");
  const data = await load();
  if (!data) notFound();
  const { doc, versions, picked } = data;
  const can = docAccess(ctx);
  const base = `/s/${subAccountId}/docs/${doc.id}`;
  const editable = can.edit && !doc.archivedAt;

  return (
    <>
      <PageHeader
        eyebrow={doc.title}
        title="Version history"
        description="A version is kept for every 10 minutes of each person's editing. Name a version to mark it, or restore an older one (the current doc is kept as a version first)."
        actions={
          <ButtonLink href={base} variant="ghost">
            <ArrowLeft /> Back to the doc
          </ButtonLink>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
        <aside className="space-y-3">
          {editable ? (
            <ActionForm action={nameDocVersionAction.bind(null, subAccountId, doc.id)} resetOnSuccess successMessage="Version saved.">
              <div className="flex gap-2">
                <Input name="label" required maxLength={100} placeholder="Name the current version" aria-label="Version name" className="h-8 text-sm" />
                <SubmitButton size="sm" aria-label="Save named version">
                  <Bookmark />
                </SubmitButton>
              </div>
            </ActionForm>
          ) : null}
          {versions.length === 0 ? (
            <p className="text-sm text-muted">No versions yet. They appear as the doc is edited.</p>
          ) : (
            <ol className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
              {versions.map((x) => (
                <li key={x.id}>
                  <Link href={`${base}/history?v=${x.id}`} className={cn("block px-4 py-3 text-sm hover:bg-surface-muted", picked?.id === x.id && "bg-brand-soft")} aria-current={picked?.id === x.id ? "true" : undefined}>
                    <span className="block font-medium text-ink">{WHEN.format(x.updatedAt)}</span>
                    {x.label ? <span className="mt-0.5 block text-xs font-medium text-brand">{x.label}</span> : null}
                    <span className="block text-xs text-muted">{x.createdByName ?? "Someone"}</span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </aside>
        <section>
          {picked ? (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted">
                  Version from {WHEN.format(picked.createdAt)}
                  {picked.label ? ` · ${picked.label}` : ""}
                </p>
                {editable ? (
                  <ConfirmDialog
                    trigger="Restore this version"
                    triggerVariant="secondary"
                    title="Restore this version?"
                    description="The doc goes back to this version. The doc as it is now is kept in the history."
                    action={restoreDocVersionAction.bind(null, subAccountId, doc.id, picked.id)}
                    confirmLabel="Restore"
                    danger={false}
                  />
                ) : null}
              </div>
              <article className="doc-page px-6 pt-8 pb-16 sm:px-14 sm:pt-12">
                <h1 className="mb-6 text-[2.25rem] leading-tight font-bold tracking-tight text-ink">{picked.title}</h1>
                {/* Stored HTML is sanitized on every write (@asr/core doc-format). */}
                <div className="doc-prose" dangerouslySetInnerHTML={{ __html: picked.html }} />
              </article>
            </>
          ) : null}
        </section>
      </div>
    </>
  );
}
