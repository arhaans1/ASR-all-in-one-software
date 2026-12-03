"use client";

import { cleanFilter, FIELD_OP_LABELS, FIELD_OPS, STANDARD_FILTER_FIELDS, type ContactFilter, type FieldCondition } from "@asr/core/contact-filter";
import { Filter, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, cn, Input } from "@/components/ui";
import { Checkbox, Label, Select } from "@/components/ui/form";
import { Dialog } from "@/components/ui/overlay";
import { contactsHref } from "./query";

type Option = { value: string; label: string };

function TagPicker({ label, value, onChange }: { label: string; value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const id = `tags-${label.replace(/\W+/g, "-").toLowerCase()}`;
  const add = (t: string) => {
    const tag = t.trim();
    if (tag && !value.includes(tag) && value.length < 20) onChange([...value, tag]);
    setDraft("");
  };
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className="flex flex-wrap items-center gap-1.5">
        {value.map((t) => (
          <button key={t} type="button" onClick={() => onChange(value.filter((x) => x !== t))} aria-label={`Remove ${t}`}>
            <Badge tone="brand">
              {t} <X className="ml-1 inline size-3" />
            </Badge>
          </button>
        ))}
        <Input
          id={id}
          list="filter-known-tags"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add(draft);
            }
          }}
          onBlur={() => draft && add(draft)}
          placeholder="Type a tag"
          maxLength={50}
          className="h-8 w-40"
        />
      </div>
    </div>
  );
}

/** "Filters" button and dialog: builds a contact filter and opens the list with it (`f=` in the address). */
export function FilterBuilder({
  base,
  list,
  listFilter,
  filter,
  tag,
  tags,
  fields,
  people,
}: {
  base: string;
  list: string | null;
  listFilter: ContactFilter | null;
  filter: ContactFilter;
  tag: string;
  tags: string[];
  fields: Option[];
  people: Option[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<ContactFilter>(filter);
  const set = <K extends keyof ContactFilter>(k: K, v: ContactFilter[K]) => setF((x) => ({ ...x, [k]: v }));
  const toggle = (k: "has" | "missing", v: "email" | "phone", on: boolean) => {
    const cur = new Set(f[k] ?? []);
    if (on) cur.add(v);
    else cur.delete(v);
    set(k, [...cur]);
  };
  const conditions = f.fields ?? [];
  const setCondition = (i: number, c: Partial<FieldCondition>) => set("fields", conditions.map((x, j) => (j === i ? { ...x, ...c } : x)));
  const fieldOptions: Option[] = [...Object.entries(STANDARD_FILTER_FIELDS).map(([value, label]) => ({ value, label })), ...fields];
  const active = Object.keys(cleanFilter({ ...filter, q: undefined })).length + (tag ? 1 : 0);
  const days = f.createdWithinDays ? String(f.createdWithinDays) : "";

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          setF(filter);
          setOpen(true);
        }}
        className={cn("h-9", active > 0 && "border-brand text-brand")}
      >
        <Filter /> Filters{active > 0 ? ` (${active})` : ""}
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title="Filter contacts" description="Contacts must match every filter you set." wide>
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            const clean = cleanFilter({ ...f, fields: conditions.filter((c) => c.key && (c.op === "empty" || c.op === "not_empty" || c.value.trim())) });
            setOpen(false);
            router.push(contactsHref(base, { list, filter: clean, listFilter, tag }));
          }}
        >
          <datalist id="filter-known-tags">
            {tags.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          <div className="grid gap-4 sm:grid-cols-3">
            <TagPicker label="Has all of these tags" value={f.tagsAll ?? []} onChange={(v) => set("tagsAll", v)} />
            <TagPicker label="Has any of these tags" value={f.tagsAny ?? []} onChange={(v) => set("tagsAny", v)} />
            <TagPicker label="Has none of these tags" value={f.tagsNone ?? []} onChange={(v) => set("tagsNone", v)} />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <Label htmlFor="flt-days">Added in the last</Label>
              <Select id="flt-days" value={days} onChange={(e) => set("createdWithinDays", e.target.value ? Number(e.target.value) : undefined)}>
                <option value="">Any time</option>
                {[1, 7, 14, 30, 90, 365].map((d) => (
                  <option key={d} value={d}>
                    {d === 1 ? "24 hours" : `${d} days`}
                  </option>
                ))}
                {days && ![1, 7, 14, 30, 90, 365].includes(Number(days)) ? <option value={days}>{days} days</option> : null}
              </Select>
            </div>
            <div>
              <Label htmlFor="flt-from">Added from</Label>
              <Input id="flt-from" type="date" value={f.createdFrom ?? ""} onChange={(e) => set("createdFrom", e.target.value || undefined)} />
            </div>
            <div>
              <Label htmlFor="flt-to">Added until</Label>
              <Input id="flt-to" type="date" value={f.createdTo ?? ""} onChange={(e) => set("createdTo", e.target.value || undefined)} />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="flt-source">Source</Label>
              <Input id="flt-source" value={f.source ?? ""} onChange={(e) => set("source", e.target.value || undefined)} placeholder="e.g. Facebook ads" maxLength={100} />
            </div>
            <div>
              <Label htmlFor="flt-owner">Owner</Label>
              <Select id="flt-owner" value={f.owner ?? ""} onChange={(e) => set("owner", (e.target.value || undefined) as ContactFilter["owner"])}>
                <option value="">Anyone or no one</option>
                <option value="none">No owner</option>
                {people.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <Checkbox label="Has email" checked={f.has?.includes("email") ?? false} onChange={(e) => toggle("has", "email", e.target.checked)} />
            <Checkbox label="Has phone" checked={f.has?.includes("phone") ?? false} onChange={(e) => toggle("has", "phone", e.target.checked)} />
            <Checkbox label="No email" checked={f.missing?.includes("email") ?? false} onChange={(e) => toggle("missing", "email", e.target.checked)} />
            <Checkbox label="No phone" checked={f.missing?.includes("phone") ?? false} onChange={(e) => toggle("missing", "phone", e.target.checked)} />
            <Checkbox label="Can get marketing email" checked={f.emailable ?? false} onChange={(e) => set("emailable", e.target.checked || undefined)} />
          </div>

          <div>
            <p className="mb-1.5 text-sm font-medium text-ink">Field conditions</p>
            <div className="space-y-2">
              {conditions.map((c, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <Select aria-label="Field" value={c.key} onChange={(e) => setCondition(i, { key: e.target.value })} className="w-48">
                    <option value="">Pick a field</option>
                    {fieldOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                  <Select aria-label="Condition" value={c.op} onChange={(e) => setCondition(i, { op: e.target.value as FieldCondition["op"] })} className="w-36">
                    {FIELD_OPS.map((op) => (
                      <option key={op} value={op}>
                        {FIELD_OP_LABELS[op]}
                      </option>
                    ))}
                  </Select>
                  {c.op === "empty" || c.op === "not_empty" ? null : (
                    <Input aria-label="Value" value={c.value} onChange={(e) => setCondition(i, { value: e.target.value })} maxLength={200} className="w-48 flex-1" />
                  )}
                  <Button variant="ghost" size="sm" aria-label="Remove condition" onClick={() => set("fields", conditions.filter((_, j) => j !== i))}>
                    <X />
                  </Button>
                </div>
              ))}
              {conditions.length < 10 ? (
                <Button variant="ghost" size="sm" onClick={() => set("fields", [...conditions, { key: "", op: "is", value: "" }])}>
                  <Plus /> Add a condition
                </Button>
              ) : null}
            </div>
            <p className="mt-1 text-xs text-muted">Tracking fields (UTM source, campaign…) are in the field list when the account has them.</p>
          </div>

          <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-4">
            <Button variant="ghost" onClick={() => setF(f.q ? { q: f.q } : {})}>
              Clear all
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit">Show contacts</Button>
            </div>
          </div>
        </form>
      </Dialog>
    </>
  );
}
