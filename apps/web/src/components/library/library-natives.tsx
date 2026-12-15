"use client";

import { libraryNativeHref, type LibraryNative } from "@asr/core/library-client";
import { ArchiveRestore, ChevronDown, Download, ExternalLink, FilePlus, FileSpreadsheet, FileText, FileUp, FolderInput, Link2, MoreVertical, Pencil, Trash2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { toast } from "sonner";
import { DocImport } from "@/components/docs/doc-import";
import { SheetImport } from "@/components/sheets/sheet-import";
import { binNativeAction, createNativeAction, deleteNativeForeverAction, moveNativeAction, renameNativeAction } from "@/app/library-native-actions";
import { Button, Input, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { ContextMenu, Dialog, DialogClose, DropdownItem, DropdownMenu, DropdownSeparator, useContextMenu } from "@/components/ui/overlay";

/** What the person may do with docs and sheets here (the database's docs.* rules decide for real). */
export type NativeAccess = { view: boolean; edit: boolean; delete: boolean };

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
const failed = <T,>(r: Result<T>): r is { error: string } => "error" in r;
/** "11 Dec 2026", in India time like the rest of the app. */
const DATE = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const dateLabel = (iso: string) => DATE.format(new Date(iso));
export const nativeLabel = (n: Pick<LibraryNative, "kind">) => (n.kind === "doc" ? "Doc" : "Sheet");

/** Makes a blank Document or Sheet in the folder and opens it in its editor (New file, and the Library's right-click menu). */
export function useNewNative(subAccountId: string, folderId: string | null) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const create = (kind: "doc" | "sheet") =>
    start(async () => {
      const res = await createNativeAction(subAccountId, kind, folderId);
      if (failed(res)) return void toast.error(res.error);
      router.push(res.data.url);
    });
  return { busy, create };
}

/** "New file" next to "New folder": a blank Document or Sheet in the open folder, opened in its editor, or an imported one. */
export function NewFileMenu({ subAccountId, folderId, disabled }: { subAccountId: string; folderId: string | null; disabled?: boolean }) {
  const { busy, create } = useNewNative(subAccountId, folderId);
  const [importing, setImporting] = useState<"doc" | "sheet" | null>(null);
  return (
    <>
    <DropdownMenu
      align="start"
      trigger={
        <Button type="button" variant="secondary" size="sm" disabled={disabled || busy}>
          <FilePlus /> {busy ? "Creating…" : "New file"} <ChevronDown className="size-3.5" />
        </Button>
      }
    >
      <DropdownItem onSelect={() => create("doc")}>
        <FileText /> Document
      </DropdownItem>
      <DropdownItem onSelect={() => create("sheet")}>
        <FileSpreadsheet /> Sheet
      </DropdownItem>
      <DropdownSeparator />
      <DropdownItem onSelect={() => setImporting("doc")}>
        <FileUp /> Import a document…
      </DropdownItem>
      <DropdownItem onSelect={() => setImporting("sheet")}>
        <FileUp /> Import a spreadsheet…
      </DropdownItem>
    </DropdownMenu>
    {importing === "doc" ? <DocImport subAccountId={subAccountId} folderId={folderId} open onOpenChange={(o) => !o && setImporting(null)} /> : null}
    {importing === "sheet" ? <SheetImport subAccountId={subAccountId} folderId={folderId} open onOpenChange={(o) => !o && setImporting(null)} /> : null}
    </>
  );
}

function NativeIcon({ item, className }: { item: LibraryNative; className?: string }) {
  const Icon = item.kind === "doc" ? FileText : FileSpreadsheet;
  return (
    <span className={cn("flex flex-col items-center justify-center gap-1", item.kind === "doc" ? "bg-sky-50 text-sky-700" : "bg-emerald-50 text-emerald-700", className)}>
      <Icon className="size-7" aria-hidden />
      <span className="text-[10px] font-medium uppercase">{nativeLabel(item)}</span>
    </span>
  );
}

/** A doc or sheet in the grid or the list: opens in its editor; its menu renames, moves, downloads, bins or restores it. */
export function NativeItem({
  layout,
  subAccountId,
  item,
  can,
  folderOptions,
  hasTabs,
}: {
  layout: "grid" | "list";
  subAccountId: string;
  item: LibraryNative;
  can: NativeAccess;
  /** Every folder as "Tab › Folder", for "Move". */
  folderOptions: { id: string; label: string }[];
  hasTabs: boolean;
}) {
  const router = useRouter();
  const [, start] = useTransition();
  const [dialog, setDialog] = useState<"rename" | "move" | "bin" | "delete" | null>(null);
  const [target, setTarget] = useState(item.folderId ?? "");
  const [name, setName] = useState(item.title);
  const href = libraryNativeHref(subAccountId, item);
  const binned = !!item.archivedAt;
  const run = (fn: () => Promise<Result<unknown>>, done: string) =>
    start(async () => {
      const res = await fn();
      if (failed(res)) return void toast.error(res.error);
      toast.success(done);
      router.refresh();
    });
  const download = item.kind === "doc" ? `${href}/export?format=docx` : `${href}/export?format=xlsx`;
  const copyLink = () =>
    void navigator.clipboard.writeText(new URL(href, window.location.origin).toString()).then(
      () => toast.success("Link copied"),
      () => toast.error("Couldn't copy the link."),
    );

  const items = binned ? (
        can.delete ? (
          <>
            <DropdownItem onSelect={() => run(() => binNativeAction(subAccountId, item.kind, item.id, false), `${nativeLabel(item)} restored`)}>
              <ArchiveRestore /> Restore
            </DropdownItem>
            <DropdownItem danger onSelect={() => setDialog("delete")}>
              <Trash2 /> Delete forever
            </DropdownItem>
          </>
        ) : (
          <DropdownItem asChild>
            <Link href={href}>
              <ExternalLink /> Open
            </Link>
          </DropdownItem>
        )
      ) : (
        <>
          <DropdownItem asChild>
            <Link href={href}>
              <ExternalLink /> Open
            </Link>
          </DropdownItem>
          <DropdownItem onSelect={copyLink}>
            <Link2 /> Copy link
          </DropdownItem>
          <DropdownItem asChild>
            <a href={download}>
              <Download /> {item.kind === "doc" ? "Download (Word)" : "Download (Excel)"}
            </a>
          </DropdownItem>
          {can.edit ? (
            <>
              <DropdownSeparator />
              <DropdownItem
                onSelect={() => {
                  setName(item.title);
                  setDialog("rename");
                }}
              >
                <Pencil /> Rename
              </DropdownItem>
              <DropdownItem
                onSelect={() => {
                  setTarget(item.folderId ?? "");
                  setDialog("move");
                }}
              >
                <FolderInput /> Move
              </DropdownItem>
            </>
          ) : null}
          {can.delete ? (
            <DropdownItem danger onSelect={() => setDialog("bin")}>
              <Trash2 /> Delete
            </DropdownItem>
          ) : null}
        </>
      );
  const menu = (
    <DropdownMenu
      trigger={
        <button type="button" className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`Actions for ${item.title}`}>
          <MoreVertical className="size-4" />
        </button>
      }
    >
      {items}
    </DropdownMenu>
  );
  // Right-click (or the Menu key) on the card: the same menu, at the pointer.
  const context = useContextMenu();

  const meta = `${nativeLabel(item)} · ${binned ? "deleted" : "edited"} ${dateLabel(binned ? item.archivedAt! : item.updatedAt)}`;
  const rename = (e: FormEvent) => {
    e.preventDefault();
    setDialog(null);
    run(() => renameNativeAction(subAccountId, item.kind, item.id, name.trim()), `${nativeLabel(item)} renamed`);
  };

  return (
    <li data-testid="library-native" onContextMenu={context.onContextMenu} className={cn(layout === "grid" ? "overflow-hidden rounded-xl border border-line bg-surface hover:border-line-strong" : "flex items-center gap-3 bg-surface px-3 py-2")}>
      <ContextMenu at={context.at} onClose={context.close} label={`Actions for ${item.title}`}>
        {items}
      </ContextMenu>
      {layout === "grid" ? (
        <>
          <Link href={href} className="block w-full" aria-label={`Open ${item.title}`}>
            <NativeIcon item={item} className="aspect-[4/3] w-full" />
          </Link>
          <div className="flex items-center gap-1 px-2.5 py-2">
            <div className="min-w-0 flex-1">
              <Link href={href} className="block truncate text-sm text-ink hover:underline" title={item.title}>
                {item.title}
              </Link>
              <p className="truncate text-xs text-muted">{meta}</p>
            </div>
            {menu}
          </div>
        </>
      ) : (
        <>
          <Link href={href} aria-label={`Open ${item.title}`} className="shrink-0 overflow-hidden rounded-md">
            <NativeIcon item={item} className="size-10 [&_span]:hidden [&_svg]:size-5" />
          </Link>
          <Link href={href} className="min-w-0 flex-1 truncate text-sm text-ink hover:underline" title={item.title}>
            {item.title}
          </Link>
          <span className="hidden w-24 text-xs text-muted sm:block">{nativeLabel(item)}</span>
          <span className="hidden w-48 truncate text-right text-xs text-muted md:block">{item.updatedByName ?? ""}</span>
          <span className="hidden w-28 text-right text-xs text-muted md:block">{dateLabel(binned ? item.archivedAt! : item.updatedAt)}</span>
          {menu}
        </>
      )}
      <Dialog open={dialog === "rename"} onOpenChange={(o) => setDialog(o ? "rename" : null)} title={`Rename ${nativeLabel(item).toLowerCase()}`}>
        <form onSubmit={rename} className="space-y-4">
          <Input aria-label="Title" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus required />
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="ghost" size="sm">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" size="sm" disabled={!name.trim()}>
              Save
            </Button>
          </div>
        </form>
      </Dialog>
      <Dialog open={dialog === "move"} onOpenChange={(o) => setDialog(o ? "move" : null)} title={`Move “${item.title}”`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setDialog(null);
            run(() => moveNativeAction(subAccountId, item.kind, item.id, target || null), `${nativeLabel(item)} moved`);
          }}
        >
          <Select aria-label="Move to folder" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">{hasTabs ? "Unfiled (no folder)" : "No folder"}</option>
            {folderOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
          <div className="flex justify-end">
            <Button type="submit" size="sm">
              Move
            </Button>
          </div>
        </form>
      </Dialog>
      <Dialog open={dialog === "bin"} onOpenChange={(o) => setDialog(o ? "bin" : null)} title={`Delete “${item.title}”?`} description="It moves to Archived, where you can restore it.">
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="sm">
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="danger"
            size="sm"
            onClick={() => {
              setDialog(null);
              run(() => binNativeAction(subAccountId, item.kind, item.id, true), `${nativeLabel(item)} deleted. Find it under Archived.`);
            }}
          >
            Delete
          </Button>
        </div>
      </Dialog>
      <Dialog open={dialog === "delete"} onOpenChange={(o) => setDialog(o ? "delete" : null)} title={`Delete “${item.title}” forever?`} description="It can't be brought back, and neither can its versions and comments.">
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="sm">
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="danger"
            size="sm"
            onClick={() => {
              setDialog(null);
              run(() => deleteNativeForeverAction(subAccountId, item.kind, item.id), `${nativeLabel(item)} deleted forever`);
            }}
          >
            Delete forever
          </Button>
        </div>
      </Dialog>
    </li>
  );
}
