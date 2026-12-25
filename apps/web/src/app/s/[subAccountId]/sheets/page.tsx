import { docsLandingFolder, listSheets } from "@asr/core";
import { Search, Sheet, Trash2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DocsSheetsNav } from "@/components/docs/docs-sheets-nav";
import { SheetImport } from "@/components/sheets/sheet-import";
import { EmptyState, Input, PageHeader, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { docAccess, libraryListRedirect } from "@/lib/docs";
import { redirect } from "next/navigation";
import { asUser, canUseLibrary, requireModule, startLoading } from "@/lib/session";
import { createSheetAction, deleteSheetForeverAction, restoreSheetAction } from "./actions";

export const metadata = { title: "Sheets" };

const WHEN = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

/** Sheets (docs/SHEETS.md): the account's spreadsheets, newest change first; the bin on its own tab. */
export default async function SheetsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ q?: string; bin?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 100);
  const bin = sp.bin === "1";
  const load = startLoading(asUser((tx) => listSheets(tx, subAccountId, { query: q, bin })));
  const ctx = await requireModule(subAccountId, "docs");
  // Docs and sheets live in the Library now; this list stays only for people without it.
  if (canUseLibrary(ctx)) {
    // The "Docs and sheets" folder (else the newest sheet's folder), not the Library's first tab.
    const folderId = sp.bin === "1" || sp.q ? null : await asUser((tx) => docsLandingFolder(tx, subAccountId, "sheet"));
    redirect(libraryListRedirect(subAccountId, sp, folderId));
  }
  const can = docAccess(ctx);
  const rows = await load();
  const base = `/s/${subAccountId}/sheets`;
  const tab = (isBin: boolean, label: string) => (
    <Link
      href={isBin ? `${base}?bin=1` : base}
      aria-current={bin === isBin ? "page" : undefined}
      className={cn("rounded-lg px-3 py-1.5 text-sm font-medium", bin === isBin ? "bg-surface-muted text-ink" : "text-muted hover:text-ink")}
    >
      {label}
    </Link>
  );
  const newSheet = can.edit ? (
    <ActionForm action={createSheetAction.bind(null, subAccountId)}>
      <SubmitButton>
        <Sheet /> New sheet
      </SubmitButton>
    </ActionForm>
  ) : null;

  return (
    <>
      <DocsSheetsNav subAccountId={subAccountId} current="sheets" />
      <PageHeader
        title="Sheets"
        description="Spreadsheets with formulas, formatting and tabs, saved as you type. Import or paste from Excel and Google Sheets, download as Excel or CSV. AI apps can read and update sheets too."
        actions={
          newSheet ? (
            <div className="flex flex-wrap gap-2">
              <SheetImport subAccountId={subAccountId} />
              {newSheet}
            </div>
          ) : null
        }
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Sheets views" className="flex gap-1">
          {tab(false, "All sheets")}
          {can.delete || bin ? tab(true, "Bin") : null}
        </nav>
        <form className="relative flex w-full max-w-xs items-center" role="search">
          {bin ? <input type="hidden" name="bin" value="1" /> : null}
          <Search className="pointer-events-none absolute left-2.5 size-4 text-subtle" />
          <Input name="q" defaultValue={q} placeholder="Search sheets" aria-label="Search sheets" className="pl-8" />
        </form>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={bin ? Trash2 : Sheet} title={q ? "No sheets match your search" : bin ? "The bin is empty" : "No sheets yet"} action={!q && !bin ? newSheet : null}>
          {q ? "Try other words." : bin ? "Sheets you move to the bin show up here." : "Start a blank sheet, or import an Excel, CSV or Google Sheets file. It saves as you type."}
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Title</th>
                <th className={cn(table.th, "hidden sm:table-cell")}>Tabs</th>
                <th className={cn(table.th, "hidden md:table-cell")}>Last edited</th>
                {bin ? (
                  <th className={table.th}>
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr data-click-row="" key={s.id} className={table.row}>
                  <td className={table.td}>
                    <RowLink href={`${base}/${s.id}`} className="font-medium text-ink hover:text-brand">
                      {s.title}
                    </RowLink>
                    {s.snippet ? <p className="mt-0.5 line-clamp-1 max-w-2xl text-xs text-muted">{s.snippet}</p> : null}
                  </td>
                  <td className={cn(table.td, "hidden text-muted sm:table-cell")}>{s.tabs}</td>
                  <td className={cn(table.td, "hidden whitespace-nowrap text-muted md:table-cell")}>
                    {WHEN.format(s.editedAt)}
                    {s.updatedByName ? <span className="block text-xs">by {s.updatedByName}</span> : null}
                  </td>
                  {bin ? (
                    <td className={cn(table.td, "text-right whitespace-nowrap")}>
                      {can.delete ? (
                        <span className="inline-flex gap-1">
                          <ConfirmDialog trigger="Restore" title="Restore this sheet?" action={restoreSheetAction.bind(null, subAccountId, s.id)} confirmLabel="Restore" danger={false} successMessage="Restored." />
                          <ConfirmDialog
                            trigger="Delete forever"
                            title="Delete this sheet for good?"
                            description="The sheet and its version history are removed. This can't be undone."
                            action={deleteSheetForeverAction.bind(null, subAccountId, s.id)}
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
