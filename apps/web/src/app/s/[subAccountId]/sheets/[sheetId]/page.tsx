import { docMentionCandidates, getSheet, listSheetComments, sheetCommentsStamp, sheetCommentViews } from "@asr/core";
import { ArrowLeft, Copy, History, Trash2 } from "lucide-react";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SheetDownloadMenu, SheetEditor } from "@/components/sheets/sheet-editor";
import { ButtonLink } from "@/components/ui";
import { docAccess, editorBackLink } from "@/lib/docs";
import { asUser, canUseLibrary, requireModule, startLoading } from "@/lib/session";
import { binSheetAction, duplicateSheetAction, restoreSheetAction } from "../actions";

export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string; sheetId: string }> }) {
  const { subAccountId, sheetId } = await params;
  const sheet = await asUser((tx) => getSheet(tx, subAccountId, sheetId)).catch(() => null);
  return { title: sheet?.title ?? "Sheet" };
}

/** One sheet in the editor (view only for people with docs.view only, and for sheets in the bin). */
export default async function SheetPage({ params, searchParams }: { params: Promise<{ subAccountId: string; sheetId: string }>; searchParams: Promise<{ imported?: string }> }) {
  const { subAccountId, sheetId } = await params;
  const importNote = ((await searchParams).imported ?? "").slice(0, 500);
  if (!/^[0-9a-f-]{36}$/i.test(sheetId)) notFound();
  const load = startLoading(
    asUser(async (tx) => {
      const s = await getSheet(tx, subAccountId, sheetId);
      if (!s) return null;
      const tabNames = Object.fromEntries(Object.values(s.data.sheets ?? {}).map((t) => [t.id, t.name ?? ""]));
      const [threads, stamp, people] = await Promise.all([listSheetComments(tx, subAccountId, sheetId, { tabNames }), sheetCommentsStamp(tx, subAccountId, sheetId), docMentionCandidates(tx, subAccountId)]);
      return { sheet: s, threads, stamp, people };
    }),
  );
  const ctx = await requireModule(subAccountId, "docs");
  const loaded = await load();
  if (!loaded) notFound();
  const { sheet, threads, stamp, people } = loaded;
  const can = docAccess(ctx);
  const base = `/s/${subAccountId}/sheets`;
  const binned = !!sheet.archivedAt;
  const back = editorBackLink(subAccountId, { kind: "sheet", folderId: sheet.folderId, archivedAt: sheet.archivedAt }, canUseLibrary(ctx));

  return (
    <div className="flex min-h-[calc(100vh-8rem)] flex-col pb-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <ButtonLink href={back.href} variant="ghost" size="sm">
          <ArrowLeft /> {back.label}
        </ButtonLink>
        <div className="flex items-center gap-1">
          <SheetDownloadMenu />
          {can.edit && !binned ? (
            <ActionForm action={duplicateSheetAction.bind(null, subAccountId, sheet.id)}>
              <SubmitButton variant="ghost" size="sm">
                <Copy /> Make a copy
              </SubmitButton>
            </ActionForm>
          ) : null}
          <ButtonLink href={`${base}/${sheet.id}/history`} variant="ghost" size="sm">
            <History /> Version history
          </ButtonLink>
          {can.delete && !binned ? (
            <ConfirmDialog
              trigger={
                <>
                  <Trash2 /> Delete
                </>
              }
              title="Delete this sheet?"
              description="It moves to Archived in the Library, where you can restore it."
              action={binSheetAction.bind(null, subAccountId, sheet.id)}
              confirmLabel="Delete"
            />
          ) : null}
        </div>
      </div>
      {importNote ? (
        <div role="status" className="mb-3 rounded-lg border border-line bg-surface-muted px-4 py-3 text-sm text-ink">
          Imported. {importNote}
        </div>
      ) : null}
      {binned ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-muted px-4 py-3 text-sm">
          <span>This sheet is archived (deleted). Restore it to edit it again.</span>
          {can.delete ? (
            <ConfirmDialog trigger="Restore" title="Restore this sheet?" action={restoreSheetAction.bind(null, subAccountId, sheet.id)} confirmLabel="Restore" danger={false} triggerVariant="secondary" successMessage="Restored." />
          ) : null}
        </div>
      ) : null}
      <SheetEditor
        key={`${sheet.id}:${sheet.revision}`}
        subAccountId={subAccountId}
        sheet={{ id: sheet.id, title: sheet.title, data: sheet.data, revision: sheet.revision, editedAt: sheet.editedAt.toISOString(), updatedByName: sheet.updatedByName }}
        canEdit={can.edit && !binned}
        comments={{
          threads: sheetCommentViews(threads),
          stamp,
          user: { id: ctx.userId, name: people.find((p) => p.userId === ctx.userId)?.name ?? "You" },
          people: people.map((p) => ({ id: p.userId, name: p.name })),
          canComment: !binned,
        }}
      />
    </div>
  );
}
