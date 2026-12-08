"use client";

import { CUSTOM_FIELD_TYPES, OPTION_FIELD_TYPES, type CustomFieldType } from "@asr/core/field-types";
import { ArrowDown, ArrowUp, Plus, Trash2, Unlink, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Input, Label, Select, Textarea } from "@/components/ui";
import type { ActionState } from "@/lib/actions";
import { deleteObjectAction, deleteRecordAction, saveObjectFieldsAction, unlinkRecordContactAction, unlinkRecordFromAction } from "./actions";

function useAct() {
  const [pending, start] = useTransition();
  const act = (run: () => Promise<ActionState>, ok?: string) =>
    start(async () => {
      const r = await run();
      if (r?.error) toast.error(r.error);
      else if (r?.message ?? ok) toast.success(r?.message ?? ok);
    });
  return { pending, act };
}

export function DeleteObjectButton({ subAccountId, objectId, name, records }: { subAccountId: string; objectId: string; name: string; records: number }) {
  const { pending, act } = useAct();
  return (
    <Button
      variant="ghost"
      disabled={pending}
      onClick={() => {
        const what = records ? ` and its ${records} ${records === 1 ? "record" : "records"}` : "";
        if (confirm(`Delete “${name}”${what}? This can't be undone.`)) act(() => deleteObjectAction(subAccountId, objectId));
      }}
    >
      <Trash2 /> Delete object
    </Button>
  );
}

export function DeleteRecordButton({ subAccountId, objectId, recordId, name }: { subAccountId: string; objectId: string; recordId: string; name: string }) {
  const { pending, act } = useAct();
  return (
    <Button
      variant="ghost"
      disabled={pending}
      onClick={() => {
        if (confirm(`Delete “${name}”? Its contacts stay.`)) act(() => deleteRecordAction(subAccountId, objectId, recordId));
      }}
    >
      <Trash2 /> Delete
    </Button>
  );
}

/** Unlinks a deal or company from a record (on the record, deal or company page). */
export function UnlinkTargetButton({ subAccountId, recordId, kind, targetId, label }: { subAccountId: string; recordId: string; kind: "deal" | "company"; targetId: string; label: string }) {
  const { pending, act } = useAct();
  return (
    <Button variant="ghost" size="sm" disabled={pending} aria-label={label} title={label} onClick={() => act(() => unlinkRecordFromAction(subAccountId, recordId, kind, targetId), "Removed.")}>
      <Unlink />
    </Button>
  );
}

export function UnlinkButton({ subAccountId, recordId, contactId, label }: { subAccountId: string; recordId: string; contactId: string; label: string }) {
  const { pending, act } = useAct();
  return (
    <Button variant="ghost" size="sm" disabled={pending} aria-label={label} title={label} onClick={() => act(() => unlinkRecordContactAction(subAccountId, recordId, contactId), "Removed.")}>
      <Unlink />
    </Button>
  );
}

type Row = { id: number; key?: string; label: string; type: CustomFieldType; options: string };
type Field = { key: string; label: string; type: string; options: string[] };

/** Admins: the object's fields (name, type, choices), in order. Existing fields keep their type. */
export function ObjectFieldsEditor({ subAccountId, objectId, fields }: { subAccountId: string; objectId: string; fields: Field[] }) {
  const router = useRouter();
  const { pending, act } = useAct();
  const [next, setNext] = useState(fields.length);
  const [rows, setRows] = useState<Row[]>(() =>
    fields.map((f, i) => ({ id: i, key: f.key, label: f.label, type: f.type as CustomFieldType, options: f.options.join("\n") })),
  );
  const update = (id: number, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const move = (index: number, by: number) =>
    setRows((list) => {
      const copy = [...list];
      const [item] = copy.splice(index, 1);
      copy.splice(index + by, 0, item!);
      return copy;
    });
  const save = () =>
    act(async () => {
      const r = await saveObjectFieldsAction(
        subAccountId,
        objectId,
        rows.map((row) => ({ key: row.key, label: row.label, type: row.type, options: row.options.split("\n").map((o) => o.trim()).filter(Boolean) })),
      );
      if (!r?.error) router.refresh();
      return r;
    }, "Fields saved.");

  return (
    <div className="space-y-3">
      {rows.length === 0 ? <p className="text-sm text-muted">No fields yet. Every record has its name; add fields for anything else you want to keep.</p> : null}
      {rows.map((row, i) => (
        <div key={row.id} className="rounded-lg border border-line p-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-40 flex-1">
              <Label htmlFor={`of-label-${row.id}`}>Field name</Label>
              <Input id={`of-label-${row.id}`} value={row.label} maxLength={60} onChange={(e) => update(row.id, { label: e.target.value })} />
            </div>
            <div className="min-w-40">
              <Label htmlFor={`of-type-${row.id}`}>Type</Label>
              <Select id={`of-type-${row.id}`} value={row.type} disabled={Boolean(row.key)} title={row.key ? "A saved field keeps its type" : undefined} onChange={(e) => update(row.id, { type: e.target.value as CustomFieldType })}>
                {CUSTOM_FIELD_TYPES.map((t) => (
                  <option key={t.type} value={t.type}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex gap-1">
              <Button variant="ghost" size="sm" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp />
              </Button>
              <Button variant="ghost" size="sm" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown />
              </Button>
              <Button variant="ghost" size="sm" aria-label={`Remove ${row.label || "field"}`} onClick={() => setRows((list) => list.filter((r) => r.id !== row.id))}>
                <X />
              </Button>
            </div>
          </div>
          {OPTION_FIELD_TYPES.includes(row.type) ? (
            <div className="mt-2">
              <Label htmlFor={`of-options-${row.id}`}>Choices (one per line)</Label>
              <Textarea id={`of-options-${row.id}`} rows={3} value={row.options} onChange={(e) => update(row.id, { options: e.target.value })} />
            </div>
          ) : null}
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          variant="secondary"
          disabled={rows.length >= 50}
          onClick={() => {
            setRows((list) => [...list, { id: next, label: "", type: "text", options: "" }]);
            setNext((n) => n + 1);
          }}
        >
          <Plus /> Add field
        </Button>
        <Button disabled={pending} onClick={save}>
          {pending ? "Saving…" : "Save fields"}
        </Button>
      </div>
      <p className="text-xs text-muted">Removing a field hides its values. A saved field can be renamed but keeps its type.</p>
    </div>
  );
}
