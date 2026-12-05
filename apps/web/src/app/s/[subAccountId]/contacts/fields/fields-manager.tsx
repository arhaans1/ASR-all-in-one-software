"use client";

import { ArrowDown, ArrowUp, Folder, GripVertical, Lock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { moveCustomFieldAction, moveCustomFieldGroupAction, moveCustomFieldsAction, reorderCustomFieldsAction } from "../actions";

export type ManagedField = { id: string; label: string; typeLabel: string; meta: string; system: boolean; readOnly: boolean; actions: ReactNode };
export type ManagedSection = { groupId: string | null; name: string; system: boolean; fields: ManagedField[] };

/**
 * The Fields tab: fields under their groups, with checkboxes for a bulk move, and drag (or the
 * arrows) to reorder fields inside a group.
 */
export function FieldsManager({
  subAccountId,
  object,
  sections: initial,
  groups,
}: {
  subAccountId: string;
  object: string;
  sections: ManagedSection[];
  groups: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [sections, setSections] = useState(initial);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState("");
  const [drag, setDrag] = useState<{ id: string; groupId: string | null } | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => setSections(initial), [initial]);

  const run = (fn: () => Promise<{ ok?: boolean; error?: string }>, done?: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) {
        toast.error(res.error ?? "Something went wrong.");
        setSections(initial);
        return;
      }
      if (done) toast.success(done);
      router.refresh();
    });

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const moveSelected = () => {
    const ids = [...selected];
    run(() => moveCustomFieldsAction(subAccountId, ids, target), `Moved ${ids.length} field${ids.length === 1 ? "" : "s"}.`);
    setSelected(new Set());
  };
  const dropOn = (groupId: string | null, overId: string) => {
    if (!drag || drag.groupId !== groupId || drag.id === overId) return setDrag(null);
    const section = sections.find((s) => s.groupId === groupId);
    if (!section) return setDrag(null);
    const ids = section.fields.map((f) => f.id).filter((id) => id !== drag.id);
    ids.splice(ids.indexOf(overId) + (section.fields.findIndex((f) => f.id === drag.id) < section.fields.findIndex((f) => f.id === overId) ? 1 : 0), 0, drag.id);
    setSections(sections.map((s) => (s.groupId === groupId ? { ...s, fields: ids.map((id) => section.fields.find((f) => f.id === id)!) } : s)));
    setDrag(null);
    run(() => reorderCustomFieldsAction(subAccountId, ids));
  };

  return (
    <div className="space-y-4">
      {selected.size > 0 ? (
        <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-4 py-2.5 shadow-sm">
          <span className="text-sm font-medium text-ink">{selected.size} selected</span>
          <Select aria-label="Move to group" value={target} onChange={(e) => setTarget(e.target.value)} className="h-9 w-56">
            <option value="">Ungrouped</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
          <Button size="sm" onClick={moveSelected} disabled={pending}>
            Move
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      ) : null}

      {sections.map((s) => (
        <Card key={s.groupId ?? "ungrouped"}>
          <p className="flex items-center gap-2 border-b border-line px-5 py-2.5 text-xs font-medium tracking-wide text-muted uppercase">
            <Folder className="size-3.5" /> {s.name}
            {s.system ? <Badge>System</Badge> : null}
            <span className="ml-auto normal-case tracking-normal">{s.fields.length} field{s.fields.length === 1 ? "" : "s"}</span>
          </p>
          {s.fields.length === 0 ? (
            <p className="px-5 py-3.5 text-sm text-muted">No fields in this group yet. Select fields and move them here, or pick this group when adding a field.</p>
          ) : (
            <ul className="divide-y divide-line">
              {s.fields.map((f, i) => (
                <li
                  key={f.id}
                  draggable
                  onDragStart={() => setDrag({ id: f.id, groupId: s.groupId })}
                  onDragOver={(e) => drag?.groupId === s.groupId && e.preventDefault()}
                  onDrop={() => dropOn(s.groupId, f.id)}
                  onDragEnd={() => setDrag(null)}
                  className={cn("flex flex-wrap items-center gap-3 px-3 py-3 sm:px-5", drag?.id === f.id && "opacity-50")}
                >
                  <GripVertical className="size-4 shrink-0 cursor-grab text-muted" aria-hidden />
                  <input type="checkbox" aria-label={`Select ${f.label}`} checked={selected.has(f.id)} onChange={() => toggle(f.id)} className="size-4 accent-[var(--brand)]" />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
                      {f.label} <Badge>{f.typeLabel}</Badge>
                      {f.readOnly ? (
                        <Badge>
                          <Lock className="size-3" />
                          Read-only
                        </Badge>
                      ) : null}
                      {f.system ? <Badge>System</Badge> : null}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-muted">{f.meta}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button size="icon" variant="ghost" aria-label={`Move ${f.label} up`} disabled={pending || i === 0} onClick={() => run(() => moveCustomFieldAction(subAccountId, object, f.id, "up"))}>
                      <ArrowUp className="size-4" />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`Move ${f.label} down`} disabled={pending || i === s.fields.length - 1} onClick={() => run(() => moveCustomFieldAction(subAccountId, object, f.id, "down"))}>
                      <ArrowDown className="size-4" />
                    </Button>
                    {f.actions}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ))}
    </div>
  );
}

/** Up / down for a group on the Groups tab. */
export function GroupMoveButtons({ subAccountId, object, groupId, first, last }: { subAccountId: string; object: string; groupId: string; first: boolean; last: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const move = (direction: "up" | "down") =>
    start(async () => {
      const res = await moveCustomFieldGroupAction(subAccountId, object, groupId, direction);
      if (!res.ok) return void toast.error(res.error);
      router.refresh();
    });
  return (
    <>
      <Button size="icon" variant="ghost" aria-label="Move group up" disabled={pending || first} onClick={() => move("up")}>
        <ArrowUp className="size-4" />
      </Button>
      <Button size="icon" variant="ghost" aria-label="Move group down" disabled={pending || last} onClick={() => move("down")}>
        <ArrowDown className="size-4" />
      </Button>
    </>
  );
}
