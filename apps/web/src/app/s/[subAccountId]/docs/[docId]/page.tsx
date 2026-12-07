import { getDoc } from "@asr/core";
import { ArrowLeft, History, Trash2 } from "lucide-react";
import { notFound } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DocEditor } from "@/components/docs/doc-editor";
import { ButtonLink } from "@/components/ui";
import { canOpenMedia } from "@/lib/dashboard-tabs";
import { docAccess } from "@/lib/docs";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { binDocAction, restoreDocAction } from "../actions";

export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string; docId: string }> }) {
  const { subAccountId, docId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(docId)) return { title: "Doc" };
  const doc = await asUser((tx) => getDoc(tx, subAccountId, docId)).catch(() => null);
  return { title: doc?.title ?? "Doc" };
}

/** One doc in the editor (or read-only for people with docs.view only, and for docs in the bin). */
export default async function DocPage({ params }: { params: Promise<{ subAccountId: string; docId: string }> }) {
  const { subAccountId, docId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(docId)) notFound();
  const load = startLoading(asUser((tx) => getDoc(tx, subAccountId, docId)));
  const ctx = await requireModule(subAccountId, "docs");
  const doc = await load();
  if (!doc) notFound();
  const can = docAccess(ctx);
  const base = `/s/${subAccountId}/docs`;
  const binned = !!doc.archivedAt;

  return (
    <div className="pb-10">
      <div data-doc-no-print className="mx-auto mb-4 flex max-w-[52rem] flex-wrap items-center justify-between gap-2">
        <ButtonLink href={binned ? `${base}?bin=1` : base} variant="ghost" size="sm">
          <ArrowLeft /> {binned ? "Bin" : "Docs"}
        </ButtonLink>
        <div className="flex items-center gap-1">
          <ButtonLink href={`${base}/${doc.id}/history`} variant="ghost" size="sm">
            <History /> Version history
          </ButtonLink>
          {can.delete && !binned ? (
            <ConfirmDialog
              trigger={
                <>
                  <Trash2 /> Move to bin
                </>
              }
              title="Move this doc to the bin?"
              description="You can restore it from the bin."
              action={binDocAction.bind(null, subAccountId, doc.id)}
              confirmLabel="Move to bin"
            />
          ) : null}
        </div>
      </div>
      {binned ? (
        <div data-doc-no-print className="mx-auto mb-4 flex max-w-[52rem] flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-muted px-4 py-3 text-sm">
          <span>This doc is in the bin. Restore it to edit it again.</span>
          {can.delete ? <ConfirmDialog trigger="Restore" title="Restore this doc?" action={restoreDocAction.bind(null, subAccountId, doc.id)} confirmLabel="Restore" danger={false} triggerVariant="secondary" successMessage="Restored." /> : null}
        </div>
      ) : null}
      <DocEditor
        key={`${doc.id}:${doc.revision}`}
        subAccountId={subAccountId}
        doc={{ id: doc.id, title: doc.title, html: doc.html, revision: doc.revision, updatedAt: doc.updatedAt.toISOString(), updatedByName: doc.updatedByName }}
        canEdit={can.edit && !binned}
        canPickMedia={canOpenMedia(ctx)}
      />
    </div>
  );
}
