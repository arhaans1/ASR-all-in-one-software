import { cellText, columnLetters, findTab, getSheet, getSheetVersion, listSheetVersions } from "@asr/core";
import { ArrowLeft, Bookmark } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ButtonLink, Input, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { docAccess } from "@/lib/docs";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { nameSheetVersionAction, restoreSheetVersionAction } from "../../actions";

export const metadata = { title: "Version history" };

const WHEN = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const PREVIEW_ROWS = 60;
const PREVIEW_COLS = 15;

/** A sheet's versions (a snapshot per 10 minutes of each person's editing, plus named ones); preview and restore. */
export default async function SheetHistoryPage({ params, searchParams }: { params: Promise<{ subAccountId: string; sheetId: string }>; searchParams: Promise<{ v?: string; tab?: string }> }) {
  const { subAccountId, sheetId } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(sheetId)) notFound();
  const load = startLoading(
    asUser(async (tx) => {
      const sheet = await getSheet(tx, subAccountId, sheetId);
      if (!sheet) return null;
      const versions = await listSheetVersions(tx, subAccountId, sheetId);
      const pickedId = sp.v && versions.some((x) => x.id === sp.v) ? sp.v : versions[0]?.id;
      return { sheet, versions, picked: pickedId ? await getSheetVersion(tx, subAccountId, sheetId, pickedId) : null };
    }),
  );
  const ctx = await requireModule(subAccountId, "docs");
  const loaded = await load();
  if (!loaded) notFound();
  const { sheet, versions, picked } = loaded;
  const can = docAccess(ctx);
  const base = `/s/${subAccountId}/sheets/${sheet.id}`;
  const editable = can.edit && !sheet.archivedAt;
  const tabs = picked ? picked.data.sheetOrder.map((id) => picked.data.sheets[id]).filter((t) => !!t) : [];
  const tab = picked ? (tabs.find((t) => t.id === sp.tab) ?? findTab(picked.data, null)) : null;

  return (
    <>
      <PageHeader
        eyebrow={sheet.title}
        title="Version history"
        description="A version is kept for every 10 minutes of each person's editing. Name a version to mark it, or restore an older one (the current sheet is kept as a version first)."
        actions={
          <ButtonLink href={base} variant="ghost">
            <ArrowLeft /> Back to the sheet
          </ButtonLink>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
        <aside className="space-y-3">
          {editable ? (
            <ActionForm action={nameSheetVersionAction.bind(null, subAccountId, sheet.id)} resetOnSuccess successMessage="Version saved.">
              <div className="flex gap-2">
                <Input name="label" required maxLength={100} placeholder="Name the current version" aria-label="Version name" className="h-8 text-sm" />
                <SubmitButton size="sm" aria-label="Save named version">
                  <Bookmark />
                </SubmitButton>
              </div>
            </ActionForm>
          ) : null}
          {versions.length === 0 ? (
            <p className="text-sm text-muted">No versions yet. They appear as the sheet is edited.</p>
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
        <section className="min-w-0">
          {picked && tab ? (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted">
                  {picked.title} · version from {WHEN.format(picked.createdAt)}
                  {picked.label ? ` · ${picked.label}` : ""}
                </p>
                {editable ? (
                  <ConfirmDialog
                    trigger="Restore this version"
                    triggerVariant="secondary"
                    title="Restore this version?"
                    description="The sheet goes back to this version. The sheet as it is now is kept in the history."
                    action={restoreSheetVersionAction.bind(null, subAccountId, sheet.id, picked.id)}
                    confirmLabel="Restore"
                    danger={false}
                  />
                ) : null}
              </div>
              {tabs.length > 1 ? (
                <nav aria-label="Tabs" className="mb-2 flex flex-wrap gap-1">
                  {tabs.map((t) => (
                    <Link key={t.id} href={`${base}/history?v=${picked.id}&tab=${t.id}`} className={cn("rounded-md px-2.5 py-1 text-xs font-medium", t.id === tab.id ? "bg-brand-soft text-ink" : "text-muted hover:text-ink")}>
                      {t.name}
                    </Link>
                  ))}
                </nav>
              ) : null}
              <div className="overflow-auto rounded-lg border border-line bg-white">
                <table className="border-collapse text-xs">
                  <thead>
                    <tr>
                      <th className="sticky top-0 border border-line bg-surface-muted px-2 py-1" />
                      {Array.from({ length: Math.min(tab.columnCount, PREVIEW_COLS) }, (_, c) => (
                        <th key={c} className="sticky top-0 min-w-20 border border-line bg-surface-muted px-2 py-1 font-medium text-muted">
                          {columnLetters(c)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: Math.min(tab.rowCount, PREVIEW_ROWS) }, (_, r) => (
                      <tr key={r}>
                        <th className="border border-line bg-surface-muted px-2 py-1 font-medium text-muted">{r + 1}</th>
                        {Array.from({ length: Math.min(tab.columnCount, PREVIEW_COLS) }, (_, c) => (
                          <td key={c} className="max-w-48 truncate border border-line px-2 py-1 text-ink">
                            {cellText(tab.cellData[r]?.[c])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-xs text-muted">The preview shows values only, up to {PREVIEW_ROWS} rows and {PREVIEW_COLS} columns. Restore the version to see it in full.</p>
            </>
          ) : null}
        </section>
      </div>
    </>
  );
}
