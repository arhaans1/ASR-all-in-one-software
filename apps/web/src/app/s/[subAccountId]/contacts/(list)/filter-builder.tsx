"use client";

import { cleanFilter, DEAL_STATUS_LABELS, DEAL_STATUSES, FIELD_OP_LABELS, fieldOpsFor, STANDARD_FILTER_FIELDS, VALUELESS_OPS, type ContactFilter, type FieldCondition } from "@asr/core/contact-filter";
import { LIFECYCLE_LABELS, LIFECYCLE_RULES, LIFECYCLE_STAGES } from "@asr/core/contact-lifecycle";
import { FILTER_DATE_OPTIONS, type DateRangeValue } from "@asr/core/date-range";
import { Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DateRangePicker } from "@/components/date-range-picker";
import { Badge, Button, Input } from "@/components/ui";
import { Checkbox, Label, Select } from "@/components/ui/form";
import { Dialog } from "@/components/ui/overlay";
import { FindWithAi } from "./find-with-ai";
import { contactsHref } from "./query";

type Option = { value: string; label: string };
type FieldOption = Option & { type?: string };

/** The value box for a condition: a date, time or number picker when the field is one. */
const VALUE_INPUT: Record<string, string> = { date: "date", datetime: "datetime-local", time: "time", number: "number", monetary: "number", lead_score: "number" };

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

/** Props of the "Filters" button (filter-button.tsx), which loads this dialog when it's first needed. */
export type FilterBuilderProps = {
  base: string;
  list: string | null;
  listFilter: ContactFilter | null;
  filter: ContactFilter;
  tag: string;
  tags: string[];
  fields: FieldOption[];
  people: Option[];
  /** Pipelines and their stages (empty without the Opportunities module: no deal filter). */
  pipelines: { id: string; name: string; stages: { id: string; name: string }[] }[];
  /** The account's custom objects (docs/CONTACTS.md "Custom objects"): filter by a linked record. */
  objects?: { id: string; name: string; primaryLabel: string; fields: { key: string; label: string }[] }[];
  /** Shows "Find with AI" at the top of the dialog. */
  subAccountId?: string;
};

/**
 * The "Filters" dialog: builds a contact filter and opens the list with it (`f=` in the address). Loaded by the button
 * in filter-button.tsx only when needed, so the filter rules (zod) stay out of the contacts list's first load. Mounted
 * afresh each time it opens, so it starts from the list's current filter.
 */
export function FilterDialog({
  open,
  onOpenChange,
  base,
  list,
  listFilter,
  filter,
  tag,
  tags,
  fields,
  people,
  pipelines,
  objects = [],
  subAccountId,
}: FilterBuilderProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const [f, setF] = useState<ContactFilter>(filter);
  const set = <K extends keyof ContactFilter>(k: K, v: ContactFilter[K]) => setF((x) => ({ ...x, [k]: v }));
  const toggle = <K extends "has" | "missing" | "dnd" | "stages">(k: K, v: NonNullable<ContactFilter[K]>[number], on: boolean) => {
    const cur = new Set<string>(f[k] ?? []);
    if (on) cur.add(v);
    else cur.delete(v);
    set(k, [...cur] as ContactFilter[K]);
  };
  const conditions = f.fields ?? [];
  const setCondition = (i: number, c: Partial<FieldCondition>) => set("fields", conditions.map((x, j) => (j === i ? { ...x, ...c } : x)));
  const fieldOptions: FieldOption[] = [...Object.entries(STANDARD_FILTER_FIELDS).map(([value, label]) => ({ value, label })), ...fields];
  const typeOf = (key: string) => (key === "lead_score" ? "lead_score" : fields.find((o) => o.value === key)?.type);
  const pickField = (i: number, key: string) => {
    const ops = fieldOpsFor(typeOf(key));
    const cur = conditions[i]!;
    setCondition(i, { key, ...(ops.includes(cur.op) ? {} : { op: ops[0]!, value: "" }) });
  };
  // Filters saved before the presets kept "added in the last N days" (N × 24 hours); it stays until other dates are picked.
  const within = f.createdWithinDays ? { id: `within-${f.createdWithinDays}`, label: f.createdWithinDays === 1 ? "Last 24 hours" : `Last ${f.createdWithinDays} × 24 hours` } : null;
  const added: DateRangeValue = f.createdPreset ? { range: f.createdPreset } : f.createdFrom || f.createdTo ? { range: "custom", from: f.createdFrom, to: f.createdTo } : within ? { range: within.id } : {};

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Filter contacts" description="Contacts must match every filter you set." wide>
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            const clean = cleanFilter({ ...f, fields: conditions.filter((c) => c.key && (VALUELESS_OPS.includes(c.op) || c.value.trim())) });
            onOpenChange(false);
            router.push(contactsHref(base, { list, filter: clean, listFilter, tag }));
          }}
        >
          {subAccountId ? <FindWithAi subAccountId={subAccountId} onFilter={(nf) => setF((cur) => ({ ...nf, q: nf.q ?? cur.q }))} /> : null}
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

          <div>
            <span className="mb-1.5 block text-sm font-medium text-ink">Added</span>
            <DateRangePicker
              options={[...FILTER_DATE_OPTIONS, ...(within ? [within] : [])]}
              value={added}
              label="Added"
              align="start"
              onChange={(v) => {
                if (within && v.range === within.id) return;
                const preset = v.range === "custom" ? undefined : (v.range as ContactFilter["createdPreset"]);
                setF((x) => ({ ...x, createdPreset: preset, createdFrom: v.from, createdTo: v.to, createdWithinDays: undefined }));
              }}
            />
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

          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-ink">Lifecycle stage</legend>
            <p className="mb-2 text-xs text-muted">Set automatically from payments and deals. Any of the ticked stages matches.</p>
            <div className="grid gap-2 sm:grid-cols-4">
              {LIFECYCLE_STAGES.map((st) => (
                <span key={st} title={LIFECYCLE_RULES[st]}>
                  <Checkbox label={LIFECYCLE_LABELS[st]} checked={f.stages?.includes(st) ?? false} onChange={(e) => toggle("stages", st, e.target.checked)} />
                </span>
              ))}
            </div>
          </fieldset>

          {pipelines.length ? (
            <div>
              <p className="mb-1.5 text-sm font-medium text-ink">Deals</p>
              <div className="grid gap-2 sm:grid-cols-4">
                <Select
                  aria-label="Has a deal"
                  value={f.deal ? (f.deal.none ? "none" : "has") : ""}
                  onChange={(e) => set("deal", e.target.value ? { ...f.deal, none: e.target.value === "none" || undefined } : undefined)}
                >
                  <option value="">Any (deal or not)</option>
                  <option value="has">Has a deal</option>
                  <option value="none">Has no deal</option>
                </Select>
                {f.deal ? (
                  <>
                    <Select aria-label="Pipeline" value={f.deal.pipelineId ?? ""} onChange={(e) => set("deal", { ...f.deal, pipelineId: e.target.value || undefined, stageId: undefined })}>
                      <option value="">In any pipeline</option>
                      {pipelines.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                    <Select aria-label="Stage" value={f.deal.stageId ?? ""} disabled={!f.deal.pipelineId} onChange={(e) => set("deal", { ...f.deal, stageId: e.target.value || undefined })}>
                      <option value="">At any stage</option>
                      {(pipelines.find((p) => p.id === f.deal?.pipelineId)?.stages ?? []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                    <Select aria-label="Deal status" value={f.deal.status ?? ""} onChange={(e) => set("deal", { ...f.deal, status: (e.target.value || undefined) as (typeof DEAL_STATUSES)[number] | undefined })}>
                      <option value="">Any status</option>
                      {DEAL_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {DEAL_STATUS_LABELS[s][0]!.toUpperCase() + DEAL_STATUS_LABELS[s].slice(1)}
                        </option>
                      ))}
                    </Select>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          {objects.length ? (
            <div>
              <p className="mb-1.5 text-sm font-medium text-ink">Custom object records</p>
              <div className="grid gap-2 sm:grid-cols-4">
                <Select
                  aria-label="Custom object"
                  value={f.record?.objectId ?? ""}
                  onChange={(e) => set("record", e.target.value ? { objectId: e.target.value, none: f.record?.none } : undefined)}
                >
                  <option value="">Any (records or not)</option>
                  {objects.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </Select>
                {f.record ? (
                  <>
                    <Select aria-label="Has a record" value={f.record.none ? "none" : "has"} onChange={(e) => set("record", { ...f.record!, none: e.target.value === "none" || undefined })}>
                      <option value="has">Has a record</option>
                      <option value="none">Has no record</option>
                    </Select>
                    <Select aria-label="Record field" value={f.record.key ?? ""} onChange={(e) => set("record", { ...f.record!, key: e.target.value || undefined })}>
                      <option value="">Any record</option>
                      {(() => {
                        const o = objects.find((x) => x.id === f.record?.objectId);
                        return o ? [{ key: "$name", label: o.primaryLabel }, ...o.fields].map((fd) => (
                          <option key={fd.key} value={fd.key}>
                            Where {fd.label} is…
                          </option>
                        )) : null;
                      })()}
                    </Select>
                    {f.record.key ? (
                      <Input aria-label="Record field value" value={f.record.value ?? ""} maxLength={200} placeholder="Value" onChange={(e) => set("record", { ...f.record!, value: e.target.value || undefined })} />
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <Checkbox label="Has email" checked={f.has?.includes("email") ?? false} onChange={(e) => toggle("has", "email", e.target.checked)} />
            <Checkbox label="Has phone" checked={f.has?.includes("phone") ?? false} onChange={(e) => toggle("has", "phone", e.target.checked)} />
            <Checkbox label="No email" checked={f.missing?.includes("email") ?? false} onChange={(e) => toggle("missing", "email", e.target.checked)} />
            <Checkbox label="No phone" checked={f.missing?.includes("phone") ?? false} onChange={(e) => toggle("missing", "phone", e.target.checked)} />
            <Checkbox label="Can get marketing email" checked={f.emailable ?? false} onChange={(e) => set("emailable", e.target.checked || undefined)} />
            <Checkbox label="Do not disturb: email" checked={f.dnd?.includes("email") ?? false} onChange={(e) => toggle("dnd", "email", e.target.checked)} />
            <Checkbox label="Do not disturb: WhatsApp" checked={f.dnd?.includes("whatsapp") ?? false} onChange={(e) => toggle("dnd", "whatsapp", e.target.checked)} />
          </div>

          <div>
            <p className="mb-1.5 text-sm font-medium text-ink">Field conditions</p>
            <div className="space-y-2">
              {conditions.map((c, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <Select aria-label="Field" value={c.key} onChange={(e) => pickField(i, e.target.value)} className="w-48">
                    <option value="">Pick a field</option>
                    {fieldOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                  <Select aria-label="Condition" value={c.op} onChange={(e) => setCondition(i, { op: e.target.value as FieldCondition["op"] })} className="w-36">
                    {fieldOpsFor(typeOf(c.key)).map((op) => (
                      <option key={op} value={op}>
                        {FIELD_OP_LABELS[op]}
                      </option>
                    ))}
                  </Select>
                  {VALUELESS_OPS.includes(c.op) ? null : (
                    <Input
                      aria-label="Value"
                      type={VALUE_INPUT[typeOf(c.key) ?? ""] ?? "text"}
                      step={typeOf(c.key) === "number" || typeOf(c.key) === "monetary" ? "any" : undefined}
                      value={c.value}
                      onChange={(e) => setCondition(i, { value: e.target.value })}
                      maxLength={200}
                      className="w-48 flex-1"
                    />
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
            <p className="mt-1 text-xs text-muted">Date, time and number fields can also be before / after or more / less than a value. Tracking fields (UTM source, campaign…) are in the field list when the account has them.</p>
          </div>

          <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-4">
            <Button variant="ghost" onClick={() => setF(f.q ? { q: f.q } : {})}>
              Clear all
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit">Show contacts</Button>
            </div>
          </div>
        </form>
      </Dialog>
  );
}
