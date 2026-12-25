import { docsLandingFolder, listDocs } from "@asr/core";
import { FileText, Search, Trash2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DocImport } from "@/components/docs/doc-import";
import { DocsSheetsNav } from "@/components/docs/docs-sheets-nav";
import { EmptyState, Input, PageHeader, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { docAccess, libraryListRedirect } from "@/lib/docs";
import { redirect } from "next/navigation";
import { asUser, canUseLibrary, requireModule, startLoading } from "@/lib/session";
import { createDocAction, deleteDocForeverAction, restoreDocAction } from "./actions";

export const metadata = { title: "Docs" };

const WHEN = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

/** Docs (docs/DOCS.md): the account's native documents, newest change first; the bin on its own tab. */
export default async function DocsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ q?: string; bin?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 100);
  const bin = sp.bin === "1";
  const load = startLoading(asUser((tx) => listDocs(tx, subAccountId, { query: q, bin })));
  const ctx = await requireModule(subAccountId, "docs");
  // Docs and sheets live in the Library now; this list stays only for people without it.
  if (canUseLibrary(ctx)) {
    // The "Docs and sheets" folder (else the newest doc's folder), not the Library's first tab.
    const folderId = sp.bin === "1" || sp.q ? null : await asUser((tx) => docsLandingFolder(tx, subAccountId, "doc"));
    redirect(libraryListRedirect(subAccountId, sp, folderId));
  }
  const can = docAccess(ctx);
  const rows = await load();
  const base = `/s/${subAccountId}/docs`;
  const tab = (isBin: boolean, label: string) => (
    <Link
      href={isBin ? `${base}?bin=1` : base}
      aria-current={bin === isBin ? "page" : undefined}
      className={cn("rounded-lg px-3 py-1.5 text-sm font-medium", bin === isBin ? "bg-surface-muted text-ink" : "text-muted hover:text-ink")}
    >
      {label}
    </Link>
  );
  const newDoc = can.edit ? (
    <ActionForm action={createDocAction.bind(null, subAccountId)}>
      <SubmitButton>
        <FileText /> New doc
      </SubmitButton>
    </ActionForm>
  ) : null;

  return (
    <>
      <DocsSheetsNav subAccountId={subAccountId} current="docs" />
      <PageHeader
        title="Docs"
        description="Write, paste or import from Google Docs or Word, and share documents with your team. AI apps can add docs here too."
        actions={
          newDoc ? (
            <div className="flex flex-wrap gap-2">
              <DocImport subAccountId={subAccountId} />
              {newDoc}
            </div>
          ) : null
        }
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Docs views" className="flex gap-1">
          {tab(false, "All docs")}
          {can.delete || bin ? tab(true, "Bin") : null}
        </nav>
        <form className="relative flex w-full max-w-xs items-center" role="search">
          {bin ? <input type="hidden" name="bin" value="1" /> : null}
          <Search className="pointer-events-none absolute left-2.5 size-4 text-subtle" />
          <Input name="q" defaultValue={q} placeholder="Search docs" aria-label="Search docs" className="pl-8" />
        </form>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={bin ? Trash2 : FileText} title={q ? "No docs match your search" : bin ? "The bin is empty" : "No docs yet"} action={!q && !bin ? newDoc : null}>
          {q ? "Try other words." : bin ? "Docs you move to the bin show up here." : "Start a blank doc, or paste in copy from Google Docs or Word. It saves as you type."}
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Title</th>
                <th className={cn(table.th, "hidden md:table-cell")}>Last edited</th>
                {bin ? <th className={table.th}><span className="sr-only">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr data-click-row="" key={d.id} className={table.row}>
                  <td className={table.td}>
                    <RowLink href={`${base}/${d.id}`} className="font-medium text-ink hover:text-brand">
                      {d.title}
                    </RowLink>
                    {d.snippet ? <p className="mt-0.5 line-clamp-1 max-w-2xl text-xs text-muted">{d.snippet}</p> : null}
                  </td>
                  <td className={cn(table.td, "hidden whitespace-nowrap text-muted md:table-cell")}>
                    {WHEN.format(d.editedAt)}
                    {d.updatedByName ? <span className="block text-xs">by {d.updatedByName}</span> : null}
                  </td>
                  {bin ? (
                    <td className={cn(table.td, "text-right whitespace-nowrap")}>
                      {can.delete ? (
                        <span className="inline-flex gap-1">
                          <ConfirmDialog trigger="Restore" title="Restore this doc?" action={restoreDocAction.bind(null, subAccountId, d.id)} confirmLabel="Restore" danger={false} successMessage="Restored." />
                          <ConfirmDialog
                            trigger="Delete forever"
                            title="Delete this doc for good?"
                            description="The doc and its version history are removed. This can't be undone."
                            action={deleteDocForeverAction.bind(null, subAccountId, d.id)}
                            confirmLabel="Delete forever"
                            successMessage="Deleted."
                          />
                        </span>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
