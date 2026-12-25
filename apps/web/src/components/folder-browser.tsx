"use client";

import { ChevronRight, Folder, FolderInput, FolderOpen, GripVertical, MoreHorizontal, Pencil, Trash2, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type DragEvent, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Button, Input, Label, Select, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog, DialogClose, DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";

export type FolderItem = { id: string; name: string; parentId: string | null; count: number; total: number };
/** One item in the list: its own cells follow the name, in the order of the browser's columns. */
export type FolderRow = { id: string; name: string; folderId: string | null; href: string; where?: string; cells: ReactNode[] };
export type FolderColumn = { label: string; className?: string };

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
const failed = <T,>(r: Result<T>): r is { error: string } => "error" in r;

/** The server actions behind a folder browser (each takes the account id first). */
export type FolderActions = {
  moveItems: (subAccountId: string, ids: string[], folderId: string | null) => Promise<Result<number>>;
  moveFolder: (subAccountId: string, folderId: string, parentId: string | null) => Promise<Result<null>>;
  renameFolder: (subAccountId: string, folderId: string, name: string) => Promise<Result<null>>;
  deleteFolder: (subAccountId: string, folderId: string) => Promise<Result<number>>;
};

/** What the items are called: "workflow" / "workflows". */
export type FolderNoun = { one: string; many: string };

/** The folders from the top down to this one. */
function pathOf(folders: FolderItem[], id: string | null): FolderItem[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: FolderItem[] = [];
  let cur = id ? byId.get(id) : undefined;
  while (cur && out.length < 12) {
    out.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

/** Every folder as "Clients / Onboarding", in that order, without the given folder and what's inside it. */
function folderOptions(folders: FolderItem[], without?: string) {
  const skip = new Set<string>();
  if (without) {
    skip.add(without);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of folders) if (f.parentId && skip.has(f.parentId) && !skip.has(f.id)) (skip.add(f.id), (grew = true));
    }
  }
  return folders
    .filter((f) => !skip.has(f.id))
    .map((f) => ({ id: f.id, label: pathOf(folders, f.id).map((p) => p.name).join(" / ") }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A list inside a folder, like GHL's Automation > Workflows (used by Automations and WhatsApp templates): breadcrumbs,
 * the folder's subfolders (open, rename, move, delete) and its items. Admins tick items (or "select all") and move them
 * to any folder at once, or drag items (or folders) onto a folder or a breadcrumb; dragging a ticked item takes every
 * ticked one. `rowMenu` replaces each item's Move button with the page's own menu (which can open Move), and
 * `bulkActions` adds buttons for the ticked items next to "Move to…".
 */
export function FolderBrowser({
  subAccountId,
  base,
  noun,
  columns,
  actions,
  manage,
  current,
  folders,
  rows,
  searching,
  emptyFolder,
  deleteNote,
  rowMenu,
  bulkActions,
}: {
  subAccountId: string;
  /** The page's path; a folder is base?folder=<id>. */
  base: string;
  noun: FolderNoun;
  /** The columns after Name. */
  columns: FolderColumn[];
  actions: FolderActions;
  manage: boolean;
  current: string | null;
  folders: FolderItem[];
  rows: FolderRow[];
  searching: boolean;
  /** Shown in an empty folder. */
  emptyFolder?: string;
  /** Said when deleting a folder, before what moves up. */
  deleteNote?: string;
  /** An item's actions menu in place of its Move button; `move` opens the Move dialog for it. */
  rowMenu?: (row: FolderRow, api: { move: () => void }) => ReactNode;
  /** More buttons for the ticked items; `clear` unticks them. */
  bulkActions?: (picked: FolderRow[], clear: () => void) => ReactNode;
}) {
  const ITEM_TYPE = `application/x-asr-${noun.one.replace(/\W+/g, "-")}`;
  const FOLDER_TYPE = `${ITEM_TYPE}-folder`;
  const items = (n: number) => plural(n, noun.one, noun.many);
  const rootLabel = `All ${noun.many}`;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [over, setOver] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkMove, setBulkMove] = useState(false);
  const [moving, setMoving] = useState<FolderRow | null>(null);
  const picked = rows.filter((r) => selected.has(r.id));
  const allPicked = rows.length > 0 && picked.length === rows.length;
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const href = (id: string | null) => (id ? `${base}?folder=${id}` : base);
  const trail = pathOf(folders, current);
  const subfolders = searching ? [] : folders.filter((f) => f.parentId === current);
  const nameOf = (id: string | null) => (id ? (folders.find((f) => f.id === id)?.name ?? "the folder") : rootLabel);

  /** Moves these items (skipping any already there) and clears the ticks. */
  const moveRows = (ids: string[], target: string | null) => {
    const moving = rows.filter((r) => ids.includes(r.id) && r.folderId !== target);
    if (!moving.length) return void toast.info(ids.length === 1 ? `It's already in ${nameOf(target)}.` : `They're already in ${nameOf(target)}.`);
    setSelected(new Set());
    run(
      () => actions.moveItems(subAccountId, moving.map((r) => r.id), target),
      () => (moving.length === 1 ? `Moved “${moving[0]!.name}” to ${nameOf(target)}.` : `Moved ${items(moving.length)} to ${nameOf(target)}.`),
    );
  };

  const run = <T,>(fn: () => Promise<Result<T>>, done: (data: T) => string) =>
    start(async () => {
      const res = await fn();
      if (failed(res)) return void toast.error(res.error);
      toast.success(done(res.data));
      router.refresh();
    });

  // Drag and drop: an item or a folder onto a folder row or a breadcrumb.
  const dropProps = (target: string | null) =>
    manage
      ? {
          onDragOver: (e: DragEvent) => {
            if (!e.dataTransfer.types.includes(ITEM_TYPE) && !e.dataTransfer.types.includes(FOLDER_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setOver(target ?? "root");
          },
          onDragLeave: () => setOver((o) => (o === (target ?? "root") ? null : o)),
          onDrop: (e: DragEvent) => {
            setOver(null);
            const wf = e.dataTransfer.getData(ITEM_TYPE);
            const folder = e.dataTransfer.getData(FOLDER_TYPE);
            if (wf) {
              e.preventDefault();
              const ids = wf.split(",");
              if (rows.filter((r) => ids.includes(r.id)).every((r) => r.folderId === target)) return;
              moveRows(ids, target);
            } else if (folder && folder !== target) {
              e.preventDefault();
              const f = folders.find((x) => x.id === folder);
              if (f && f.parentId === target) return;
              run(() => actions.moveFolder(subAccountId, folder, target), () => `Moved the folder “${f?.name ?? ""}” to ${nameOf(target)}.`);
            }
          },
        }
      : {};
  const dragProps = (type: string, id: string) =>
    manage
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            // A ticked item brings the other ticked ones with it.
            e.dataTransfer.setData(type, type === ITEM_TYPE && selected.has(id) ? picked.map((r) => r.id).join(",") : id);
            e.dataTransfer.effectAllowed = "move";
          },
        }
      : {};

  const empty = !subfolders.length && !rows.length;
  const pick = manage && rows.length > 0;
  const cols = 1 + columns.length + (manage ? 1 : 0) + (pick ? 1 : 0);
  return (
    <div aria-busy={pending || undefined}>
      <nav aria-label="Folder path" className="mb-3 flex min-w-0 flex-wrap items-center gap-1 text-sm">
        {[{ id: null as string | null, name: rootLabel }, ...trail].map((f, i, all) => {
          const last = i === all.length - 1;
          return (
            <span key={f.id ?? "root"} className="flex min-w-0 items-center gap-1">
              {i > 0 ? <ChevronRight className="size-3.5 shrink-0 text-subtle" aria-hidden /> : null}
              {last && !searching ? (
                <span aria-current="page" className="truncate rounded-md px-1.5 py-0.5 font-medium text-ink">
                  {f.name}
                </span>
              ) : (
                <Link
                  href={href(f.id)}
                  {...dropProps(f.id)}
                  className={cn("truncate rounded-md px-1.5 py-0.5 text-muted hover:bg-surface-muted hover:text-ink", over === (f.id ?? "root") && "bg-brand/10 text-ink ring-1 ring-brand")}
                >
                  {f.name}
                </Link>
              )}
            </span>
          );
        })}
      </nav>
      {manage && picked.length ? (
        <div role="region" aria-label={`Selected ${noun.many}`} className="sticky top-14 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-brand/30 bg-surface px-3 py-2 shadow-sm lg:top-2">
          <span className="mr-2 text-sm font-medium text-ink">{items(picked.length)} selected</span>
          <Button size="sm" variant="secondary" onClick={() => setBulkMove(true)} disabled={pending}>
            <FolderInput /> Move to…
          </Button>
          {bulkActions?.(picked, () => setSelected(new Set()))}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            <X /> Clear
          </Button>
        </div>
      ) : null}
      <MoveDialog
        open={bulkMove}
        onOpenChange={setBulkMove}
        title={`Move ${items(picked.length)}`}
        description="Pick any folder or subfolder."
        initial={picked.length && picked.every((r) => r.folderId === picked[0]!.folderId) ? picked[0]!.folderId : null}
        always
        rootLabel={rootLabel}
        options={folderOptions(folders)}
        onMove={(target) => moveRows(picked.map((r) => r.id), target)}
      />
      {rowMenu ? (
        <MoveDialog
          key={moving?.id ?? "none"}
          open={moving !== null}
          onOpenChange={(o) => !o && setMoving(null)}
          title="Move to folder"
          description={moving?.name}
          initial={moving?.folderId ?? null}
          always
          rootLabel={rootLabel}
          options={folderOptions(folders)}
          onMove={(target) => moving && moveRows([moving.id], target)}
        />
      ) : null}
      <div className={table.wrap}>
        <table className={`${table.table} ${table.stack}`}>
          <thead className={table.head}>
            <tr>
              {pick ? (
                <th className="w-10 pl-4">
                  <input
                    type="checkbox"
                    aria-label={`Select all ${noun.many} here`}
                    checked={allPicked}
                    ref={(el) => {
                      if (el) el.indeterminate = picked.length > 0 && !allPicked;
                    }}
                    onChange={() => setSelected(allPicked ? new Set() : new Set(rows.map((r) => r.id)))}
                    className="size-4 accent-[var(--brand)]"
                  />
                </th>
              ) : null}
              <th className={table.th}>Name</th>
              {columns.map((c) => (
                <th key={c.label} className={table.th}>
                  {c.label}
                </th>
              ))}
              {manage ? (
                <th className={table.th}>
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {empty ? (
              <tr>
                <td colSpan={cols} className={`${table.td} text-muted`}>
                  {searching ? `No ${noun.many} match.` : current ? (emptyFolder ?? `This folder is empty. Create a ${noun.one} or a folder here, or drag ${noun.many} onto it.`) : `No ${noun.many} here yet.`}
                </td>
              </tr>
            ) : null}
            {subfolders.map((f) => (
              <tr data-click-row="" key={f.id} data-folder-row={f.name} {...dragProps(FOLDER_TYPE, f.id)} {...dropProps(f.id)} className={cn(table.row, over === f.id && "bg-brand/5 outline-2 -outline-offset-2 outline-brand")}>
                {pick ? <td className="w-10 pl-4" /> : null}
                <td className={table.td} data-main="">
                  <RowLink href={href(f.id)} className="group inline-flex items-center gap-2 font-medium text-ink">
                    {manage ? <GripVertical className="size-3.5 shrink-0 cursor-grab text-subtle" aria-hidden /> : null}
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-amber-500/10 text-amber-600" aria-hidden>
                      <Folder className="size-4 group-hover:hidden" />
                      <FolderOpen className="hidden size-4 group-hover:block" />
                    </span>
                    <span className="group-hover:underline">{f.name}</span>
                  </RowLink>
                </td>
                <td colSpan={columns.length} className={`${table.td} text-muted`} data-label="Inside">
                  {items(f.total)}
                  {folders.some((c) => c.parentId === f.id) ? ` · ${plural(folders.filter((c) => c.parentId === f.id).length, "folder")}` : ""}
                </td>
                {manage ? (
                  <td className={`${table.td} text-right`} data-actions="">
                    <FolderMenu subAccountId={subAccountId} folder={f} folders={folders} run={run} nameOf={nameOf} actions={actions} items={items} rootLabel={rootLabel} deleteNote={deleteNote ?? `No ${noun.many} are deleted.`} />
                  </td>
                ) : null}
              </tr>
            ))}
            {rows.map((w) => (
              <tr data-click-row="" key={w.id} {...dragProps(ITEM_TYPE, w.id)} className={cn(table.row, selected.has(w.id) && "bg-brand-soft/60")}>
                {pick ? (
                  <td className="w-10 pl-4" data-pick="">
                    <input type="checkbox" aria-label={`Select ${w.name}`} checked={selected.has(w.id)} onChange={() => toggle(w.id)} className="size-4 accent-[var(--brand)]" />
                  </td>
                ) : null}
                <td className={table.td} data-main="">
                  <span className="inline-flex items-center gap-2">
                    {manage ? <GripVertical className="size-3.5 shrink-0 cursor-grab text-subtle" aria-hidden /> : null}
                    <RowLink href={w.href} className="font-medium text-ink hover:underline">
                      {w.name}
                    </RowLink>
                  </span>
                  {w.where ? (
                    <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted">
                      <Folder className="size-3" aria-hidden /> {w.where}
                    </span>
                  ) : null}
                </td>
                {columns.map((c, i) => (
                  <td key={c.label} className={cn(table.td, c.className)} data-label={c.label}>
                    {w.cells[i]}
                  </td>
                ))}
                {manage && rowMenu ? (
                  <td className={`${table.td} text-right`} data-actions="">
                    {rowMenu(w, { move: () => setMoving(w) })}
                  </td>
                ) : manage ? (
                  <td className={`${table.td} text-right`} data-actions="">
                    <MoveDialog
                      title="Move to folder"
                      description={w.name}
                      triggerLabel={`Move ${w.name} to a folder`}
                      initial={w.folderId}
                      rootLabel={rootLabel}
                      options={folderOptions(folders)}
                      onMove={(target) => moveRows([w.id], target)}
                    />
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {manage && !empty ? <p className="mt-2 text-xs text-muted">Tip: tick several {noun.many} to {bulkActions ? "work on" : "move"} them together, or drag a {noun.one} or a folder onto a folder, or onto a name in the path above.</p> : null}
    </div>
  );
}

function MoveDialog({
  title,
  description,
  triggerLabel,
  initial,
  options,
  onMove,
  open,
  onOpenChange,
  always,
  rootLabel,
}: {
  rootLabel: string;
  title: string;
  description?: string;
  triggerLabel?: string;
  initial: string | null;
  options: { id: string; label: string }[];
  onMove: (target: string | null) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Call onMove even when the folder picked is the one it started on (several items from different folders). */
  always?: boolean;
}) {
  const [own, setOwn] = useState(false);
  const isOpen = open ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const [target, setTarget] = useState(initial ?? "");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setOpen(false);
    if (always || (target || null) !== initial) onMove(target || null);
  };
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(o) => {
        if (o) setTarget(initial ?? "");
        setOpen(o);
      }}
      title={title}
      description={description}
      trigger={
        triggerLabel ? (
          <Button type="button" variant="ghost" size="sm" aria-label={triggerLabel}>
            <FolderInput className="size-4" aria-hidden /> Move
          </Button>
        ) : undefined
      }
    >
      <form className="space-y-4" onSubmit={submit}>
        <div>
          <Label htmlFor="move-target">Folder</Label>
          <Select id="move-target" value={target} onChange={(e) => setTarget(e.target.value)} autoFocus>
            <option value="">{rootLabel} (no folder)</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="secondary" size="sm">
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" size="sm">
            Move
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function FolderMenu({
  subAccountId,
  folder,
  folders,
  run,
  nameOf,
  actions,
  items,
  rootLabel,
  deleteNote,
}: {
  subAccountId: string;
  folder: FolderItem;
  folders: FolderItem[];
  run: <T>(fn: () => Promise<Result<T>>, done: (data: T) => string) => void;
  nameOf: (id: string | null) => string;
  actions: FolderActions;
  items: (n: number) => string;
  rootLabel: string;
  deleteNote: string;
}) {
  const [dialog, setDialog] = useState<"rename" | "move" | "delete" | null>(null);
  const [name, setName] = useState(folder.name);
  const opener = (d: "rename" | "move" | "delete") => (o: boolean) => setDialog(o ? d : null);
  const subs = folders.filter((f) => f.parentId === folder.id).length;
  return (
    <>
      <DropdownMenu
        trigger={
          <button type="button" className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`Actions for folder ${folder.name}`}>
            <MoreHorizontal className="size-4" />
          </button>
        }
      >
        <DropdownItem
          onSelect={() => {
            setName(folder.name);
            setDialog("rename");
          }}
        >
          <Pencil /> Rename
        </DropdownItem>
        <DropdownItem onSelect={() => setDialog("move")}>
          <FolderInput /> Move to…
        </DropdownItem>
        <DropdownSeparator />
        <DropdownItem danger onSelect={() => setDialog("delete")}>
          <Trash2 /> Delete folder
        </DropdownItem>
      </DropdownMenu>
      <Dialog open={dialog === "rename"} onOpenChange={opener("rename")} title="Rename folder">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setDialog(null);
            if (name.trim() !== folder.name) run(() => actions.renameFolder(subAccountId, folder.id, name), () => "Folder renamed.");
          }}
        >
          <div>
            <Label htmlFor={`rename-${folder.id}`}>Folder name</Label>
            <Input id={`rename-${folder.id}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required autoFocus />
          </div>
          <div className="flex justify-end">
            <Button type="submit" size="sm">
              Save
            </Button>
          </div>
        </form>
      </Dialog>
      <MoveDialog
        open={dialog === "move"}
        onOpenChange={opener("move")}
        title={`Move “${folder.name}”`}
        description="The folder moves with everything in it."
        initial={folder.parentId}
        rootLabel={rootLabel}
        options={folderOptions(folders, folder.id)}
        onMove={(target) => run(() => actions.moveFolder(subAccountId, folder.id, target), () => `Moved to ${nameOf(target)}.`)}
      />
      <Dialog open={dialog === "delete"} onOpenChange={opener("delete")} title={`Delete “${folder.name}”?`}>
        <p className="text-sm text-muted">
          {deleteNote}{" "}
          {folder.count || subs
            ? `Its ${[folder.count ? items(folder.count) : "", subs ? plural(subs, "folder") : ""].filter(Boolean).join(" and ")} move up to ${nameOf(folder.parentId)}.`
            : "The folder is empty."}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="secondary" size="sm">
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="danger"
            size="sm"
            onClick={() => {
              setDialog(null);
              run(() => actions.deleteFolder(subAccountId, folder.id), (moved) => (moved ? `Folder deleted. ${items(moved)} moved up.` : "Folder deleted."));
            }}
          >
            Delete folder
          </Button>
        </div>
      </Dialog>
    </>
  );
}
