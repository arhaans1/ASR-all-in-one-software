"use client";

import { Copy, FolderInput, MoreHorizontal, Pause, Pencil, Play, PowerOff, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ComponentProps } from "react";
import { toast } from "sonner";
import { FolderBrowser, type FolderRow } from "@/components/folder-browser";
import { Button, Input, Label } from "@/components/ui";
import { Dialog, DialogClose, DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { duplicateWorkflowFromListAction, pauseWorkflowsAction, renameWorkflowAction, setWorkflowStatusAction } from "./actions";
import { DeleteWorkflowsDialog } from "./delete-workflows-dialog";

/** What the row menu needs to know about each workflow: whether it's on. */
export type WorkflowRowState = Record<string, { status: string }>;
type Item = { id: string; name: string };

/**
 * The Automations list (folders, ticks, drag and drop: FolderBrowser) with each workflow's "⋯" menu (Rename,
 * Duplicate, Pause / Turn on, Move, Delete) and Turn off and Delete for the ticked ones. Deleted rows leave the list
 * at once; the page then refreshes from the server.
 */
export function WorkflowList({
  states,
  canDelete,
  ...browser
}: Omit<ComponentProps<typeof FolderBrowser>, "rowMenu" | "bulkActions"> & {
  states: WorkflowRowState;
  canDelete: boolean;
}) {
  const { subAccountId, manage, rows } = browser;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState<{ items: Item[]; clear?: () => void } | null>(null);
  const [renaming, setRenaming] = useState<Item | null>(null);
  const [name, setName] = useState("");
  const visible = removed.size ? rows.filter((r) => !removed.has(r.id)) : rows;

  const run = <T,>(fn: () => Promise<{ ok: true; data: T } | { ok?: false; error: string }>, done: (data: T) => void) =>
    start(async () => {
      const res = await fn();
      if ("error" in res) return void toast.error(res.error);
      done(res.data);
      router.refresh();
    });

  const toggle = (row: FolderRow) => {
    const on = states[row.id]?.status === "active";
    run(
      () => setWorkflowStatusAction(subAccountId, row.id, on ? "paused" : "active"),
      () => toast.success(on ? `Paused “${row.name}”.` : `“${row.name}” is on.`),
    );
  };
  const duplicate = (row: FolderRow) =>
    run(
      () => duplicateWorkflowFromListAction(subAccountId, row.id),
      (copy) => toast.success(`Copied as “${copy.name}” (a draft).`, { action: { label: "Open", onClick: () => router.push(`${browser.base}/${copy.id}`) } }),
    );
  const turnOff = (picked: FolderRow[], clear: () => void) => {
    const on = picked.filter((r) => states[r.id]?.status === "active");
    if (!on.length) return void toast.info(picked.length === 1 ? "It isn't on." : "None of them are on.");
    run(
      () => pauseWorkflowsAction(subAccountId, on.map((r) => r.id)),
      (n) => {
        clear();
        toast.success(n === 1 ? `Turned off “${on[0]!.name}”.` : `Turned off ${n} workflows.`);
      },
    );
  };

  return (
    <div aria-busy={pending || undefined}>
      <FolderBrowser
        {...browser}
        rows={visible}
        rowMenu={
          manage
            ? (row, api) => (
                <DropdownMenu
                  trigger={
                    <button type="button" className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`Actions for ${row.name}`}>
                      <MoreHorizontal className="size-4" />
                    </button>
                  }
                >
                  <DropdownItem
                    onSelect={() => {
                      setName(row.name);
                      setRenaming({ id: row.id, name: row.name });
                    }}
                  >
                    <Pencil /> Rename
                  </DropdownItem>
                  <DropdownItem onSelect={() => duplicate(row)}>
                    <Copy /> Duplicate
                  </DropdownItem>
                  <DropdownItem onSelect={() => toggle(row)}>
                    {states[row.id]?.status === "active" ? (
                      <>
                        <Pause /> Pause
                      </>
                    ) : (
                      <>
                        <Play /> Turn on
                      </>
                    )}
                  </DropdownItem>
                  <DropdownItem onSelect={api.move}>
                    <FolderInput /> Move to…
                  </DropdownItem>
                  {canDelete ? (
                    <>
                      <DropdownSeparator />
                      <DropdownItem danger onSelect={() => setDeleting({ items: [{ id: row.id, name: row.name }] })}>
                        <Trash2 className="text-danger!" /> Delete
                      </DropdownItem>
                    </>
                  ) : null}
                </DropdownMenu>
              )
            : undefined
        }
        bulkActions={
          manage
            ? (picked, clear) => (
                <>
                  <Button size="sm" variant="secondary" onClick={() => turnOff(picked, clear)} disabled={pending}>
                    <PowerOff /> Turn off
                  </Button>
                  {canDelete ? (
                    <Button size="sm" variant="danger" onClick={() => setDeleting({ items: picked.map((r) => ({ id: r.id, name: r.name })), clear })} disabled={pending}>
                      <Trash2 /> Delete
                    </Button>
                  ) : null}
                </>
              )
            : undefined
        }
      />
      <DeleteWorkflowsDialog
        subAccountId={subAccountId}
        items={deleting?.items ?? []}
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        onDeleted={(gone) => {
          deleting?.clear?.();
          setRemoved((s) => new Set([...s, ...gone.map((g) => g.id)]));
          setDeleting(null);
          router.refresh();
        }}
        onPaused={() => {
          deleting?.clear?.();
          setDeleting(null);
          router.refresh();
        }}
      />
      <Dialog open={renaming !== null} onOpenChange={(o) => !o && setRenaming(null)} title="Rename workflow">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const target = renaming;
            setRenaming(null);
            if (!target || name.trim() === target.name) return;
            run(
              () => renameWorkflowAction(subAccountId, target.id, name),
              (saved) => toast.success(`Renamed to “${saved}”.`),
            );
          }}
        >
          <div>
            <Label htmlFor="rename-workflow">Workflow name</Label>
            <Input id="rename-workflow" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required autoFocus />
          </div>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="secondary" size="sm">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" size="sm">
              Save
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
