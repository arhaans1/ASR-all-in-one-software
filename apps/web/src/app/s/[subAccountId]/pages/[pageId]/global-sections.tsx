"use client";

import { SECTION_LABELS, type StoredSection } from "@asr/core/page-schema";
import { Layers, Loader2, Pencil, Trash2 } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Input, Label } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { createGlobalSectionAction, deleteGlobalSectionAction, listGlobalSectionsAction, renameGlobalSectionAction, type GlobalSectionItem } from "../actions";

/** "Make global" on a section (docs/FUNNELS.md "Global sections"): name it, then it can be added to other pages. */
export function MakeGlobalDialog({
  subAccountId,
  pageId,
  section,
  saveFirst,
  onClose,
  onCreated,
}: {
  subAccountId: string;
  pageId: string;
  section: StoredSection | null;
  saveFirst: () => Promise<boolean>;
  onClose: () => void;
  onCreated: (g: GlobalSectionItem, sectionId: string) => void;
}) {
  const [name, setName] = useState("");
  const [busy, start] = useTransition();
  useEffect(() => {
    if (section) setName(SECTION_LABELS[section.type]);
  }, [section]);
  const submit = () =>
    start(async () => {
      if (!section) return;
      if (!(await saveFirst())) return;
      const res = await createGlobalSectionAction(subAccountId, pageId, section.id, name);
      if (!res.ok) return void toast.error(res.error);
      const { id: _id, globalId: _g, hideOn: _h, ...body } = section;
      onCreated({ id: res.data, name: name.trim(), label: SECTION_LABELS[section.type], section: body, pageCount: 1 }, section.id);
      toast.success("Global section saved. Add it to other pages from Add section.");
      onClose();
    });
  return (
    <Dialog
      open={section !== null}
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Make this a global section"
      description="Use it on other pages from Add section. Changing it on any page changes it on all of them (live pages when you publish)."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="space-y-3"
      >
        <div>
          <Label htmlFor="global-name">Name</Label>
          <Input id="global-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required autoFocus placeholder="e.g. Main menu" />
        </div>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy || !name.trim()}>
            {busy ? <Loader2 className="animate-spin" /> : <Layers />} Save as global section
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The account's global sections: how many pages use each, rename and delete (pages keep their copies). */
export function GlobalSectionsDialog({
  subAccountId,
  open,
  onOpenChange,
  onChanged,
  onDeleted,
}: {
  subAccountId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onChanged: (list: GlobalSectionItem[]) => void;
  onDeleted: (id: string) => void;
}) {
  const [list, setList] = useState<GlobalSectionItem[] | null>(null);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [confirm, setConfirm] = useState<GlobalSectionItem | null>(null);
  const [busy, start] = useTransition();
  const load = () =>
    start(async () => {
      const res = await listGlobalSectionsAction(subAccountId);
      if (!res.ok) return void toast.error(res.error);
      setList(res.data);
      onChanged(res.data);
    });
  useEffect(() => {
    if (open) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange} title="Global sections" description="Sections used on several pages. Add one to this page from Add section." wide>
        {!list ? (
          <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" /> Loading…</p>
        ) : list.length === 0 ? (
          <p className="text-sm text-muted">No global sections yet. Use the layers button on a section (Make global) to save one.</p>
        ) : (
          <ul className="divide-y divide-line" aria-label="Global sections">
            {list.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center gap-2 py-2.5" data-global-row>
                {editing?.id === g.id ? (
                  <form
                    className="flex flex-1 items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      start(async () => {
                        const res = await renameGlobalSectionAction(subAccountId, g.id, editing.name);
                        if (!res.ok) return void toast.error(res.error);
                        setEditing(null);
                        load();
                      });
                    }}
                  >
                    <Input aria-label="New name" value={editing.name} onChange={(e) => setEditing({ id: g.id, name: e.target.value })} maxLength={80} autoFocus className="h-8" />
                    <Button size="sm" type="submit" disabled={busy || !editing.name.trim()}>Save</Button>
                    <Button size="sm" type="button" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                  </form>
                ) : (
                  <>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-ink">{g.name}</p>
                      <p className="text-xs text-muted">
                        {g.label} · {g.pageCount === 1 ? "on 1 page" : `on ${g.pageCount} pages`}
                      </p>
                    </div>
                    <Button size="sm" variant="ghost" onClick={() => setEditing({ id: g.id, name: g.name })} aria-label={`Rename ${g.name}`}>
                      <Pencil /> Rename
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirm(g)} aria-label={`Delete ${g.name}`}>
                      <Trash2 /> Delete
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Dialog>
      <Dialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)} title={`Delete “${confirm?.name ?? ""}”?`} description="Pages using it keep the section as their own copy; it just stops being shared.">
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              start(async () => {
                if (!confirm) return;
                const res = await deleteGlobalSectionAction(subAccountId, confirm.id);
                if (!res.ok) return void toast.error(res.error);
                onDeleted(confirm.id);
                setConfirm(null);
                toast.success("Global section deleted. Pages kept their copies.");
                load();
              })
            }
          >
            Delete global section
          </Button>
        </div>
      </Dialog>
    </>
  );
}
