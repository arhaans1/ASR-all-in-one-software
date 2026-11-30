"use client";

import { ICONS, type StoredSection } from "@asr/core/page-schema";
import { Plus, Trash2 } from "lucide-react";
import { Button, Input, Label, Select } from "@/components/ui";

type Obj = Record<string, unknown>;

const LABELS: Record<string, string> = {
  ctaHref: "Button link",
  secondaryCtaHref: "Second button link",
  secondaryCtaLabel: "Second button text",
  imageUrl: "Image link (https://…)",
  align: "Layout",
  icon: "Icon",
  highlighted: "Highlight this plan",
  alt: "Image description (for accessibility)",
  eyebrow: "Small line above heading",
  subheading: "Subheading",
  heading: "Heading",
  role: "Role / company",
  period: "Period",
  caption: "Caption",
};

/** Fields that are easier to edit in a form than by clicking on the page. */
const FORM_ONLY = new Set(["ctaHref", "secondaryCtaHref", "imageUrl", "align", "icon", "highlighted", "alt"]);
/** Optional texts that can be switched on/off here. */
const OPTIONAL_TEXT = new Set(["eyebrow", "subheading", "secondaryCtaLabel", "role", "period", "caption", "heading"]);

function FieldEditor({ name, value, onChange, nullable }: { name: string; value: unknown; onChange: (v: unknown) => void; nullable: boolean }) {
  const label = LABELS[name] ?? name;
  if (name === "align") {
    return (
      <div>
        <Label>{label}</Label>
        <Select value={String(value)} onChange={(e) => onChange(e.target.value)}>
          <option value="center">Centred</option>
          <option value="left">Text left, image right</option>
        </Select>
      </div>
    );
  }
  if (name === "icon") {
    return (
      <div>
        <Label>{label}</Label>
        <Select value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {ICONS.map((i) => (
            <option key={i} value={i}>
              {i}
            </option>
          ))}
        </Select>
      </div>
    );
  }
  if (typeof value === "boolean") {
    return (
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-brand" />
        {label}
      </label>
    );
  }
  if (nullable && value === null) {
    return (
      <button type="button" onClick={() => onChange("")} className="text-left text-sm font-medium text-brand hover:underline">
        + Add {label.toLowerCase()}
      </button>
    );
  }
  return (
    <div>
      <div className="flex items-center justify-between">
        <Label>{label}</Label>
        {nullable ? (
          <button type="button" onClick={() => onChange(null)} className="text-xs text-muted hover:text-danger">
            Remove
          </button>
        ) : null}
      </div>
      <Input value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function fieldsOf(obj: Obj, onChange: (key: string, v: unknown) => void) {
  return Object.entries(obj)
    .filter(([k, v]) => k !== "id" && k !== "type" && !Array.isArray(v) && (FORM_ONLY.has(k) || OPTIONAL_TEXT.has(k) || typeof v === "boolean"))
    .map(([k, v]) => <FieldEditor key={k} name={k} value={v} nullable={OPTIONAL_TEXT.has(k) || k === "imageUrl" || k === "secondaryCtaHref"} onChange={(nv) => onChange(k, nv)} />);
}

/** Links, images, layout and list items for one section. Text itself is edited on the page. */
export function SectionSettings({
  section,
  onChange,
  formOptions,
  calendarOptions,
}: {
  section: StoredSection;
  onChange: (s: StoredSection) => void;
  formOptions: { id: string; name: string }[];
  calendarOptions: { id: string; name: string }[];
}) {
  const s = section as unknown as Obj;
  const set = (key: string, value: unknown) => onChange({ ...s, [key]: value } as unknown as StoredSection);
  if (section.type === "booking") {
    return (
      <div className="space-y-5">
        <div>
          <Label>Calendar</Label>
          <Select value={section.calendarId ?? ""} onChange={(e) => set("calendarId", e.target.value || null)}>
            <option value="">Choose a calendar…</option>
            {calendarOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          <p className="mt-1 text-xs text-muted">Visitors see open times from this calendar and can book right on the page.</p>
        </div>
        {fieldsOf(s, set)}
      </div>
    );
  }
  if (section.type === "form") {
    return (
      <div className="space-y-5">
        <div>
          <Label>Form</Label>
          <Select value={section.formId ?? ""} onChange={(e) => set("formId", e.target.value || null)}>
            <option value="">Choose a form…</option>
            {formOptions.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
          <p className="mt-1 text-xs text-muted">Create and edit forms under Forms. Changes to a form show on every page that uses it.</p>
        </div>
        {fieldsOf(s, set)}
      </div>
    );
  }
  const lists = Object.entries(s).filter(([, v]) => Array.isArray(v)) as [string, Obj[]][];

  return (
    <div className="space-y-5">
      {fieldsOf(s, set)}
      {lists.map(([key, items]) => (
        <div key={key} className="space-y-3">
          <p className="text-sm font-semibold text-ink capitalize">{key}</p>
          {items.map((item, i) => (
            <div key={i} className="space-y-3 rounded-lg border border-line p-3">
              <div className="flex items-center justify-between text-xs font-medium text-muted">
                <span>
                  {(item.title ?? item.name ?? item.question ?? item.label ?? `Item ${i + 1}`) as string}
                </span>
                <button
                  type="button"
                  aria-label="Remove item"
                  disabled={items.length <= 1}
                  onClick={() => set(key, items.filter((_, k) => k !== i))}
                  className="rounded p-1 hover:bg-danger/10 hover:text-danger disabled:opacity-30"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
              {fieldsOf(item, (k, v) => set(key, items.map((it, n) => (n === i ? { ...it, [k]: v } : it))))}
              {Array.isArray(item.features) ? (
                <div className="space-y-2">
                  <Label>Plan features</Label>
                  {(item.features as string[]).map((f, k) => (
                    <div key={k} className="flex gap-2">
                      <Input
                        value={f}
                        onChange={(e) => set(key, items.map((it, n) => (n === i ? { ...it, features: (it.features as string[]).map((x, m) => (m === k ? e.target.value : x)) } : it)))}
                      />
                      <button
                        type="button"
                        aria-label="Remove feature"
                        onClick={() => set(key, items.map((it, n) => (n === i ? { ...it, features: (it.features as string[]).filter((_, m) => m !== k) } : it)))}
                        className="rounded p-1 text-muted hover:text-danger"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => set(key, items.map((it, n) => (n === i ? { ...it, features: [...(it.features as string[]), "New feature"] } : it)))}
                    className="text-sm font-medium text-brand hover:underline"
                  >
                    + Add feature
                  </button>
                </div>
              ) : null}
            </div>
          ))}
          <Button type="button" size="sm" variant="secondary" onClick={() => set(key, [...items, structuredClone(items[items.length - 1] ?? {})])}>
            <Plus /> Add item
          </Button>
        </div>
      ))}
      <p className="text-xs text-muted">Tip: click any text on the page to change it.</p>
    </div>
  );
}
