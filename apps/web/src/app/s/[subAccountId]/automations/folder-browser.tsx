"use client";

import { ChevronRight, Folder, FolderInput, FolderOpen, GripVertical, MoreVertical, Pencil, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type DragEvent, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Button, Input, Label, Select, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog, DialogClose, DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { deleteWorkflowFolderAction, moveWorkflowFolderAction, moveWorkflowsAction, renameWorkflowFolderAction } from "./actions";

export type FolderItem = { id: string; name: string; parentId: string | null; count: number; total: number };
export type WorkflowRow = { id: string; name: string; folderId: string | null; where?: string; trigger: ReactNode; status: ReactNode; active: number; completed: number };

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
const failed = <T,>(r: Result<T>): r is { error: string } => "error" in r;

const WORKFLOW_TYPE = "application/x-asr-workflow";
const FOLDER_TYPE = "application/x-asr-workflow-folder";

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

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The Automations list inside a folder, like GHL's Automation > Workflows: breadcrumbs, the folder's subfolders (open,
 * rename, move, delete) and its workflows. Admins tick workflows (or "select all") and move them to any folder at once,
 * or drag workflows (or folders) onto a folder or a breadcrumb; dragging a ticked workflow takes every ticked one.
 */
export function FolderBrowser({
  subAccountId,
  manage,
  current,
  folders,
  rows,
  searching,
}: {
  subAccountId: string;
  manage: boolean;
  current: string | null;
  folders: FolderItem[];
  rows: WorkflowRow[];
  searching: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [over, setOver] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkMove, setBulkMove] = useState(false);
  const picked = rows.filter((r) => selected.has(r.id));
  const allPicked = rows.length > 0 && picked.length === rows.length;
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const base = `/s/${subAccountId}/automations`;
  const href = (id: string | null) => (id ? `${base}?folder=${id}` : base);
  const trail = pathOf(folders, current);
  const subfolders = searching ? [] : folders.filter((f) => f.parentId === current);
  const nameOf = (id: string | null) => (id ? (folders.find((f) => f.id === id)?.name ?? "the folder") : "All workflows");

  /** Moves these workflows (skipping any already there) and clears the ticks. */
  const moveRows = (ids: string[], target: string | null) => {
    const moving = rows.filter((r) => ids.includes(r.id) && r.folderId !== target);
    if (!moving.length) return void toast.info(ids.length === 1 ? `It's already in ${nameOf(target)}.` : `They're already in ${nameOf(target)}.`);
    setSelected(new Set());
    run(
      () => moveWorkflowsAction(subAccountId, moving.map((r) => r.id), target),
      () => (moving.length === 1 ? `Moved “${moving[0]!.name}” to ${nameOf(target)}.` : `Moved ${plural(moving.length, "workflow")} to ${nameOf(target)}.`),
    );
  };

  const run = <T,>(fn: () => Promise<Result<T>>, done: (data: T) => string) =>
    start(async () => {
      const res = await fn();
      if (failed(res)) return void toast.error(res.error);
      toast.success(done(res.data));
      router.refresh();
    });

  // Drag and drop: a workflow or a folder onto a folder row or a breadcrumb.
  const dropProps = (target: string | null) =>
    manage
      ? {
          onDragOver: (e: DragEvent) => {
            if (!e.dataTransfer.types.includes(WORKFLOW_TYPE) && !e.dataTransfer.types.includes(FOLDER_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setOver(target ?? "root");
          },
          onDragLeave: () => setOver((o) => (o === (target ?? "root") ? null : o)),
          onDrop: (e: DragEvent) => {
            setOver(null);
            const wf = e.dataTransfer.getData(WORKFLOW_TYPE);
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
              run(() => moveWorkflowFolderAction(subAccountId, folder, target), () => `Moved the folder “${f?.name ?? ""}” to ${nameOf(target)}.`);
            }
          },
        }
      : {};
  const dragProps = (type: string, id: string) =>
    manage
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            // A ticked workflow brings the other ticked ones with it.
            e.dataTransfer.setData(type, type === WORKFLOW_TYPE && selected.has(id) ? picked.map((r) => r.id).join(",") : id);
            e.dataTransfer.effectAllowed = "move";
          },
        }
      : {};

  const empty = !subfolders.length && !rows.length;
  const pick = manage && rows.length > 0;
  const cols = 5 + (manage ? 1 : 0) + (pick ? 1 : 0);
  return (
    <div aria-busy={pending || undefined}>
      <nav aria-label="Folder path" className="mb-3 flex min-w-0 flex-wrap items-center gap-1 text-sm">
        {[{ id: null as string | null, name: "All workflows" }, ...trail].map((f, i, all) => {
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
        <div role="region" aria-label="Selected workflows" className="sticky top-14 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-brand/30 bg-surface px-3 py-2 shadow-sm lg:top-2">
          <span className="mr-2 text-sm font-medium text-ink">{plural(picked.length, "workflow")} selected</span>
          <Button size="sm" variant="secondary" onClick={() => setBulkMove(true)} disabled={pending}>
            <FolderInput /> Move to…
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            <X /> Clear
          </Button>
        </div>
      ) : null}
      <MoveDialog
        open={bulkMove}
        onOpenChange={setBulkMove}
        title={`Move ${plural(picked.length, "workflow")}`}
        description="Pick any folder or subfolder."
        initial={picked.length && picked.every((r) => r.folderId === picked[0]!.folderId) ? picked[0]!.folderId : null}
        always
        options={folderOptions(folders)}
        onMove={(target) => moveRows(picked.map((r) => r.id), target)}
      />
      <div className={table.wrap}>
        <table className={`${table.table} ${table.stack}`}>
          <thead className={table.head}>
            <tr>
              {pick ? (
                <th className="w-10 pl-4">
                  <input
                    type="checkbox"
                    aria-label="Select all workflows here"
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
              <th className={table.th}>Trigger</th>
              <th className={table.th}>Status</th>
              <th className={table.th}>In progress</th>
              <th className={table.th}>Completed</th>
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
                  {searching ? "No workflows match." : current ? "This folder is empty. Create a workflow or a folder here, or drag workflows onto it." : "No workflows here yet."}
                </td>
              </tr>
            ) : null}
            {subfolders.map((f) => (
              <tr key={f.id} data-folder-row={f.name} {...dragProps(FOLDER_TYPE, f.id)} {...dropProps(f.id)} className={cn(table.row, over === f.id && "bg-brand/5 outline-2 -outline-offset-2 outline-brand")}>
                {pick ? <td className="w-10 pl-4" /> : null}
                <td className={table.td} data-main="">
                  <Link href={href(f.id)} className="group inline-flex items-center gap-2 font-medium text-ink">
                    {manage ? <GripVertical className="size-3.5 shrink-0 cursor-grab text-subtle" aria-hidden /> : null}
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-amber-500/10 text-amber-600" aria-hidden>
                      <Folder className="size-4 group-hover:hidden" />
                      <FolderOpen className="hidden size-4 group-hover:block" />
                    </span>
                    <span className="group-hover:underline">{f.name}</span>
                  </Link>
                </td>
                <td colSpan={4} className={`${table.td} text-muted`} data-label="Inside">
                  {plural(f.total, "workflow")}
                  {folders.some((c) => c.parentId === f.id) ? ` · ${plural(folders.filter((c) => c.parentId === f.id).length, "folder")}` : ""}
                </td>
                {manage ? (
                  <td className={`${table.td} text-right`} data-actions="">
                    <FolderMenu subAccountId={subAccountId} folder={f} folders={folders} run={run} nameOf={nameOf} />
                  </td>
                ) : null}
              </tr>
            ))}
            {rows.map((w) => (
              <tr key={w.id} {...dragProps(WORKFLOW_TYPE, w.id)} className={cn(table.row, selected.has(w.id) && "bg-brand-soft/60")}>
                {pick ? (
                  <td className="w-10 pl-4" data-pick="">
                    <input type="checkbox" aria-label={`Select ${w.name}`} checked={selected.has(w.id)} onChange={() => toggle(w.id)} className="size-4 accent-[var(--brand)]" />
                  </td>
                ) : null}
                <td className={table.td} data-main="">
                  <span className="inline-flex items-center gap-2">
                    {manage ? <GripVertical className="size-3.5 shrink-0 cursor-grab text-subtle" aria-hidden /> : null}
                    <Link href={`${base}/${w.id}`} className="font-medium text-ink hover:underline">
                      {w.name}
                    </Link>
                  </span>
                  {w.where ? (
                    <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted">
                      <Folder className="size-3" aria-hidden /> {w.where}
                    </span>
                  ) : null}
                </td>
                <td className={`${table.td} text-muted`} data-label="Trigger">{w.trigger}</td>
                <td className={table.td} data-label="Status">{w.status}</td>
                <td className={table.td} data-label="In progress">{w.active}</td>
                <td className={table.td} data-label="Completed">{w.completed}</td>
                {manage ? (
                  <td className={`${table.td} text-right`} data-actions="">
                    <MoveDialog
                      title="Move to folder"
                      description={w.name}
                      triggerLabel={`Move ${w.name} to a folder`}
                      initial={w.folderId}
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
      {manage && !empty ? <p className="mt-2 text-xs text-muted">Tip: tick several workflows to move them together, or drag a workflow or a folder onto a folder, or onto a name in the path above.</p> : null}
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
}: {
  title: string;
  description?: string;
  triggerLabel?: string;
  initial: string | null;
  options: { id: string; label: string }[];
  onMove: (target: string | null) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Call onMove even when the folder picked is the one it started on (several workflows from different folders). */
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
            <option value="">All workflows (no folder)</option>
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
}: {
  subAccountId: string;
  folder: FolderItem;
  folders: FolderItem[];
  run: <T>(fn: () => Promise<Result<T>>, done: (data: T) => string) => void;
  nameOf: (id: string | null) => string;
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
            <MoreVertical className="size-4" />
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
            if (name.trim() !== folder.name) run(() => renameWorkflowFolderAction(subAccountId, folder.id, name), () => "Folder renamed.");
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
        options={folderOptions(folders, folder.id)}
        onMove={(target) => run(() => moveWorkflowFolderAction(subAccountId, folder.id, target), () => `Moved to ${nameOf(target)}.`)}
      />
      <Dialog open={dialog === "delete"} onOpenChange={opener("delete")} title={`Delete “${folder.name}”?`}>
        <p className="text-sm text-muted">
          No workflows are deleted.{" "}
          {folder.count || subs
            ? `Its ${[folder.count ? plural(folder.count, "workflow") : "", subs ? plural(subs, "folder") : ""].filter(Boolean).join(" and ")} move up to ${nameOf(folder.parentId)}.`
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
              run(() => deleteWorkflowFolderAction(subAccountId, folder.id), (moved) => (moved ? `Folder deleted. ${plural(moved, "workflow")} moved up.` : "Folder deleted."));
            }}
          >
            Delete folder
          </Button>
        </div>
      </Dialog>
    </>
  );
}
