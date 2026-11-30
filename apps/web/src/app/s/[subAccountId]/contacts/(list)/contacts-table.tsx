"use client";

import { Tag, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Avatar, Badge, Button, cn, Input, table } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { bulkDeleteAction, bulkTagAction } from "../actions";

export type ContactRow = {
  id: string;
  name: string;
  subtitle: string;
  email: string | null;
  phone: string | null;
  tags: string[];
  added: string;
};

function TagDialog({
  mode,
  open,
  onOpenChange,
  knownTags,
  onSubmit,
  count,
}: {
  mode: "add" | "remove";
  open: boolean;
  onOpenChange: (o: boolean) => void;
  knownTags: string[];
  onSubmit: (tag: string) => void;
  count: number;
}) {
  const [tag, setTag] = useState("");
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setTag("");
      }}
      title={mode === "add" ? `Add a tag to ${count} ${count === 1 ? "contact" : "contacts"}` : `Remove a tag from ${count} ${count === 1 ? "contact" : "contacts"}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (tag.trim()) onSubmit(tag.trim());
        }}
        className="space-y-4"
      >
        <Input autoFocus list="known-tags" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="e.g. webinar-dec" aria-label="Tag" maxLength={50} />
        <datalist id="known-tags">
          {knownTags.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        {knownTags.length ? (
          <div className="flex flex-wrap gap-1.5">
            {knownTags.slice(0, 12).map((t) => (
              <button key={t} type="button" onClick={() => setTag(t)} className={cn("rounded-md", tag === t && "ring-2 ring-brand")}>
                <Badge>{t}</Badge>
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={!tag.trim()}>
            {mode === "add" ? "Add tag" : "Remove tag"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Contacts table with row selection and bulk actions (tag, untag, delete). */
export function ContactsTable({
  subAccountId,
  rows,
  knownTags,
  canDelete,
}: {
  subAccountId: string;
  rows: ContactRow[];
  knownTags: string[];
  canDelete: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<"add" | "remove" | "delete" | null>(null);
  const [pending, startTransition] = useTransition();
  const ids = useMemo(() => rows.map((r) => r.id), [rows]);
  const allSelected = selected.size > 0 && ids.every((id) => selected.has(id));
  const count = selected.size;

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  function run(action: () => Promise<{ error?: string; message?: string } | undefined>) {
    startTransition(async () => {
      const r = await action();
      if (r?.error) {
        toast.error(r.error);
        return;
      }
      if (r?.message) toast.success(r.message);
      setDialog(null);
      setSelected(new Set());
      router.refresh();
    });
  }

  return (
    <>
      {count > 0 ? (
        <div className="sticky top-14 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-brand/30 bg-surface px-3 py-2 shadow-sm lg:top-2">
          <span className="mr-2 text-sm font-medium text-ink">{count} selected</span>
          <Button size="sm" variant="secondary" onClick={() => setDialog("add")} disabled={pending}>
            <Tag /> Add tag
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setDialog("remove")} disabled={pending}>
            <Tag /> Remove tag
          </Button>
          {canDelete ? (
            <Button size="sm" variant="danger" onClick={() => setDialog("delete")} disabled={pending}>
              <Trash2 /> Delete
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())} className="ml-auto">
            <X /> Clear
          </Button>
        </div>
      ) : null}

      <div className={table.wrap}>
        <table className={table.table}>
          <thead className={table.head}>
            <tr>
              <th className="w-10 pl-4">
                <input
                  type="checkbox"
                  aria-label="Select all on this page"
                  checked={allSelected}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(ids))}
                  className="size-4 accent-[var(--brand)]"
                />
              </th>
              <th className={table.th}>Name</th>
              <th className={`${table.th} hidden md:table-cell`}>Email</th>
              <th className={`${table.th} hidden lg:table-cell`}>Phone</th>
              <th className={`${table.th} hidden sm:table-cell`}>Tags</th>
              <th className={`${table.th} hidden xl:table-cell`}>Added</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} className={cn(table.row, selected.has(c.id) && "bg-brand-soft/60")}>
                <td className="w-10 pl-4">
                  <input
                    type="checkbox"
                    aria-label={`Select ${c.name}`}
                    checked={selected.has(c.id)}
                    onChange={() => toggle(c.id)}
                    className="size-4 accent-[var(--brand)]"
                  />
                </td>
                <td className={table.td}>
                  <div className="flex items-center gap-3">
                    <Avatar name={c.name} />
                    <div className="min-w-0">
                      <Link href={`/s/${subAccountId}/contacts/${c.id}`} className="font-medium text-ink hover:underline">
                        {c.name}
                      </Link>
                      <p className="truncate text-xs text-muted">{c.subtitle}</p>
                    </div>
                  </div>
                </td>
                <td className={`${table.td} hidden text-muted md:table-cell`}>{c.email}</td>
                <td className={`${table.td} hidden text-muted lg:table-cell`}>{c.phone}</td>
                <td className={`${table.td} hidden sm:table-cell`}>
                  <div className="flex flex-wrap gap-1">
                    {c.tags.slice(0, 3).map((tag) => (
                      <Badge key={tag}>{tag}</Badge>
                    ))}
                    {c.tags.length > 3 ? <Badge>+{c.tags.length - 3}</Badge> : null}
                  </div>
                </td>
                <td className={`${table.td} hidden text-muted xl:table-cell`}>{c.added}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {dialog === "add" || dialog === "remove" ? (
        <TagDialog
          mode={dialog}
          open
          count={count}
          onOpenChange={(o) => !o && setDialog(null)}
          knownTags={knownTags}
          onSubmit={(tag) => run(() => bulkTagAction(subAccountId, [...selected], tag, dialog))}
        />
      ) : null}
      <Dialog
        open={dialog === "delete"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={`Delete ${count} ${count === 1 ? "contact" : "contacts"}?`}
        description="Their notes and deals are deleted too. This can't be undone."
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setDialog(null)}>
            Cancel
          </Button>
          <Button variant="danger" disabled={pending} onClick={() => run(() => bulkDeleteAction(subAccountId, [...selected]))}>
            <Trash2 /> Delete
          </Button>
        </div>
      </Dialog>
    </>
  );
}
