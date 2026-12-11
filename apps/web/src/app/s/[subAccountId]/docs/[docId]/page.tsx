import { docMentionCandidates, getDoc, listDocComments } from "@asr/core";
import { ArrowLeft, Download, FileDown, FileText, FileType, History, Trash2 } from "lucide-react";
import { notFound } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DocEditor } from "@/components/docs/doc-editor";
import { buttonClass, ButtonLink } from "@/components/ui";
import { DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import { canOpenMedia } from "@/lib/dashboard-tabs";
import { docAccess, editorBackLink } from "@/lib/docs";
import { asUser, canUseLibrary, requireModule, startLoading } from "@/lib/session";
import { binDocAction, restoreDocAction } from "../actions";
import { commentsView } from "../comments-view";

export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string; docId: string }> }) {
  const { subAccountId, docId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(docId)) return { title: "Doc" };
  const doc = await asUser((tx) => getDoc(tx, subAccountId, docId)).catch(() => null);
  return { title: doc?.title ?? "Doc" };
}

/** One doc in the editor (or read-only for people with docs.view only, and for docs in the bin), with its comments. */
export default async function DocPage({ params, searchParams }: { params: Promise<{ subAccountId: string; docId: string }>; searchParams: Promise<{ comment?: string }> }) {
  const { subAccountId, docId } = await params;
  const { comment } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(docId)) notFound();
  const load = startLoading(
    asUser(async (tx) => {
      const d = await getDoc(tx, subAccountId, docId);
      if (!d) return null;
      const [threads, people] = await Promise.all([listDocComments(tx, subAccountId, docId, { html: d.html }), docMentionCandidates(tx, subAccountId)]);
      return { doc: d, threads, people };
    }),
  );
  const ctx = await requireModule(subAccountId, "docs");
  const loaded = await load();
  if (!loaded) notFound();
  const { doc, threads, people } = loaded;
  const can = docAccess(ctx);
  const base = `/s/${subAccountId}/docs`;
  const binned = !!doc.archivedAt;
  const back = editorBackLink(subAccountId, { kind: "doc", folderId: doc.folderId, archivedAt: doc.archivedAt }, canUseLibrary(ctx));

  return (
    <div className="pb-10">
      <div data-doc-no-print className="mx-auto mb-4 flex max-w-[52rem] flex-wrap items-center justify-between gap-2">
        <ButtonLink href={back.href} variant="ghost" size="sm">
          <ArrowLeft /> {back.label}
        </ButtonLink>
        <div className="flex items-center gap-1">
          <DropdownMenu
            trigger={
              <button type="button" className={buttonClass("ghost", "sm")}>
                <Download /> Download
              </button>
            }
          >
            <DropdownItem asChild>
              <a href={`${base}/${doc.id}/export?format=docx`} download>
                <FileType /> Word (.docx)
              </a>
            </DropdownItem>
            <DropdownItem asChild>
              <a href={`${base}/${doc.id}/export?format=pdf`} download>
                <FileText /> PDF
              </a>
            </DropdownItem>
            {doc.originalName ? (
              <DropdownItem asChild>
                <a href={`${base}/${doc.id}/original`} title={`Download ${doc.originalName}`}>
                  <FileDown /> Original {doc.source === "google_doc" ? "(Google Doc as Word)" : "Word file"}
                </a>
              </DropdownItem>
            ) : null}
          </DropdownMenu>
          <ButtonLink href={`${base}/${doc.id}/history`} variant="ghost" size="sm">
            <History /> Version history
          </ButtonLink>
          {can.delete && !binned ? (
            <ConfirmDialog
              trigger={
                <>
                  <Trash2 /> Delete
                </>
              }
              title="Delete this doc?"
              description="It moves to Archived in the Library, where you can restore it."
              action={binDocAction.bind(null, subAccountId, doc.id)}
              confirmLabel="Delete"
            />
          ) : null}
        </div>
      </div>
      {binned ? (
        <div data-doc-no-print className="mx-auto mb-4 flex max-w-[52rem] flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-muted px-4 py-3 text-sm">
          <span>This doc is archived (deleted). Restore it to edit it again.</span>
          {can.delete ? <ConfirmDialog trigger="Restore" title="Restore this doc?" action={restoreDocAction.bind(null, subAccountId, doc.id)} confirmLabel="Restore" danger={false} triggerVariant="secondary" successMessage="Restored." /> : null}
        </div>
      ) : null}
      <DocEditor
        key={`${doc.id}:${doc.revision}`}
        subAccountId={subAccountId}
        doc={{ id: doc.id, title: doc.title, html: doc.html, revision: doc.revision, updatedAt: doc.editedAt.toISOString(), updatedByName: doc.updatedByName }}
        canEdit={can.edit && !binned}
        canPickMedia={canOpenMedia(ctx)}
        comments={{
          initial: { threads: commentsView(threads), revision: doc.revision, allowComments: doc.allowComments && !binned },
          people,
          me: ctx.userId,
          canModerate: can.delete,
          openThread: comment && /^[0-9a-f-]{36}$/i.test(comment) ? comment : null,
        }}
      />
    </div>
  );
}
