"use client";

import type { ContactFilter } from "@asr/core/contact-filter";
import { ArrowLeft, ArrowRight, Bookmark, ChevronDown, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, cn, Input } from "@/components/ui";
import { Dialog, DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { createSmartListAction, deleteSmartListAction, moveSmartListAction, updateSmartListAction } from "../actions";

type List = { id: string; name: string; count: number };
type Result = { error?: string; message?: string; link?: string } | undefined;

const chip = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm whitespace-nowrap transition-colors";

/** Smart lists as tabs above the contacts table, with save, rename, update, reorder and delete. */
export function SmartListsBar({
  subAccountId,
  base,
  lists,
  activeId,
  filter,
  filtered,
  dirty,
  canEdit,
}: {
  subAccountId: string;
  base: string;
  lists: List[];
  activeId: string | null;
  /** The filters showing now (what "Save" saves). */
  filter: ContactFilter;
  filtered: boolean;
  /** The open list's filters were changed. */
  dirty: boolean;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [dialog, setDialog] = useState<"save" | "rename" | "delete" | null>(null);
  const [name, setName] = useState("");
  const active = lists.find((l) => l.id === activeId) ?? null;
  const index = active ? lists.indexOf(active) : -1;

  function run(action: () => Promise<Result>) {
    start(async () => {
      const r = await action();
      if (r?.error) {
        toast.error(r.error);
        return;
      }
      if (r?.message) toast.success(r.message);
      setDialog(null);
      if (r?.link) router.push(r.link);
      router.refresh();
    });
  }

  if (!lists.length && !(canEdit && filtered)) return null;

  return (
    <div className="mb-4 flex items-center gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Smart lists">
      <Link href={base} role="tab" aria-selected={!activeId} className={cn(chip, !activeId ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}>
        All contacts
      </Link>
      {lists.map((l) =>
        l.id === activeId && canEdit ? (
          <DropdownMenu
            key={l.id}
            align="start"
            trigger={
              <button type="button" role="tab" aria-selected className={cn(chip, "border-brand bg-brand-soft text-brand")}>
                <Bookmark className="size-3.5" /> {l.name}
                <span className="text-xs opacity-75">{l.count.toLocaleString("en-IN")}</span>
                {dirty ? <span className="text-xs">• edited</span> : null}
                <ChevronDown className="size-3.5" />
              </button>
            }
          >
            {dirty ? (
              <DropdownItem onSelect={() => run(() => updateSmartListAction(subAccountId, l.id, { filter }))}>
                <RefreshCw /> Save filters to this list
              </DropdownItem>
            ) : null}
            <DropdownItem
              onSelect={() => {
                setName(l.name);
                setDialog("rename");
              }}
            >
              <Pencil /> Rename
            </DropdownItem>
            {index > 0 ? (
              <DropdownItem onSelect={() => run(() => moveSmartListAction(subAccountId, l.id, "up"))}>
                <ArrowLeft /> Move left
              </DropdownItem>
            ) : null}
            {index < lists.length - 1 ? (
              <DropdownItem onSelect={() => run(() => moveSmartListAction(subAccountId, l.id, "down"))}>
                <ArrowRight /> Move right
              </DropdownItem>
            ) : null}
            <DropdownSeparator />
            <DropdownItem danger onSelect={() => setDialog("delete")}>
              <Trash2 /> Delete list
            </DropdownItem>
          </DropdownMenu>
        ) : (
          <Link
            key={l.id}
            href={`${base}?list=${l.id}`}
            role="tab"
            aria-selected={l.id === activeId}
            className={cn(chip, l.id === activeId ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}
          >
            <Bookmark className="size-3.5" /> {l.name}
            <span className="text-xs opacity-75">{l.count.toLocaleString("en-IN")}</span>
          </Link>
        ),
      )}
      {canEdit && filtered && (!active || dirty) ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setName("");
            setDialog("save");
          }}
          className="shrink-0"
        >
          <Bookmark /> {active ? "Save as new list" : "Save as smart list"}
        </Button>
      ) : null}

      <Dialog
        open={dialog === "save" || dialog === "rename"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={dialog === "rename" ? "Rename smart list" : "Save as smart list"}
        description={dialog === "rename" ? undefined : "Everyone on the account's team sees it. Contacts join and leave the list as they change."}
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            run(() => (dialog === "rename" && active ? updateSmartListAction(subAccountId, active.id, { name }) : createSmartListAction(subAccountId, name, filter)));
          }}
        >
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Hot leads this week" aria-label="List name" maxLength={80} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !name.trim()}>
              {dialog === "rename" ? "Rename" : "Save list"}
            </Button>
          </div>
        </form>
      </Dialog>
      <Dialog open={dialog === "delete"} onOpenChange={(o) => !o && setDialog(null)} title={`Delete "${active?.name ?? ""}"?`} description="Only the saved filters are deleted. The contacts stay.">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setDialog(null)}>
            Cancel
          </Button>
          <Button variant="danger" disabled={pending} onClick={() => active && run(() => deleteSmartListAction(subAccountId, active.id))}>
            <Trash2 /> Delete list
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
