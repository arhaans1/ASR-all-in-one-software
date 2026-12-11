import type { CustomFieldDef } from "@asr/core";
import { DateField, Field, Label, Select, Textarea } from "./ui";

/**
 * Inputs for custom fields, named `cf:<key>`. Checkboxes and multi-selects also send a
 * hidden empty value so "nothing selected" can clear a field. No hooks: usable on the
 * server and inside client components.
 */
export function CustomFieldInput({ def, value }: { def: CustomFieldDef; value: unknown }) {
  const name = `cf:${def.key}`;
  const id = `cf-${def.object}-${def.key}`;
  const text = value === undefined || value === null ? "" : Array.isArray(value) ? value.join(", ") : String(value);
  const placeholder = def.placeholder ?? undefined;

  switch (def.type) {
    case "checkbox":
      return (
        <label className="flex items-center gap-2 pt-1 text-sm text-ink">
          <input type="hidden" name={name} value="" />
          <input type="checkbox" name={name} value="on" defaultChecked={value === true} className="size-4 accent-[var(--brand)]" />
          {def.label}
        </label>
      );
    case "select":
      return (
        <div>
          <Label htmlFor={id}>{def.label}</Label>
          <Select id={id} name={name} defaultValue={text}>
            <option value="">{placeholder ?? "—"}</option>
            {def.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </Select>
        </div>
      );
    case "radio":
      return (
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink">{def.label}</legend>
          <input type="hidden" name={name} value="" />
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {def.options.map((o) => (
              <label key={o} className="inline-flex items-center gap-1.5 text-sm text-ink">
                <input type="radio" name={name} value={o} defaultChecked={text === o} className="accent-[var(--brand)]" />
                {o}
              </label>
            ))}
          </div>
        </fieldset>
      );
    case "multi_select": {
      const selected = Array.isArray(value) ? (value as string[]) : [];
      return (
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink">{def.label}</legend>
          <input type="hidden" name={name} value="" />
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 rounded-lg border border-line bg-surface-muted/40 px-3 py-2">
            {def.options.map((o) => (
              <label key={o} className="inline-flex items-center gap-1.5 text-sm text-ink">
                <input type="checkbox" name={name} value={o} defaultChecked={selected.includes(o)} className="size-4 accent-[var(--brand)]" />
                {o}
              </label>
            ))}
          </div>
        </fieldset>
      );
    }
    case "list": {
      const hint = `${id}-hint`;
      return (
        <div>
          <Label htmlFor={id}>{def.label}</Label>
          <Textarea
            id={id}
            name={name}
            defaultValue={Array.isArray(value) ? value.join("\n") : text}
            placeholder={placeholder ?? "One per line"}
            rows={Math.min(8, Math.max(3, (Array.isArray(value) ? value.length : 0) + 1))}
            aria-describedby={hint}
          />
          <p id={hint} className="mt-1 text-xs text-muted">
            One entry per line, up to 20.
          </p>
        </div>
      );
    }
    case "textarea":
      return (
        <div>
          <Label htmlFor={id}>{def.label}</Label>
          <Textarea id={id} name={name} defaultValue={text} placeholder={placeholder} rows={3} />
        </div>
      );
    case "number":
      return <Field label={def.label} name={name} id={id} type="number" step="any" defaultValue={text} placeholder={placeholder} />;
    case "monetary":
      return <Field label={`${def.label} (₹)`} name={name} id={id} inputMode="decimal" defaultValue={text} placeholder={placeholder ?? "0"} />;
    case "date":
      return (
        <div>
          <Label htmlFor={id}>{def.label}</Label>
          <DateField id={id} name={name} defaultValue={text} className="w-full" />
        </div>
      );
    case "time":
      return <Field label={def.label} name={name} id={id} type="time" defaultValue={text} />;
    case "datetime":
      return <Field label={def.label} name={name} id={id} type="datetime-local" defaultValue={text} />;
    case "email":
      return <Field label={def.label} name={name} id={id} type="email" defaultValue={text} placeholder={placeholder} />;
    case "phone":
      return <Field label={def.label} name={name} id={id} type="tel" defaultValue={text} placeholder={placeholder ?? "+91"} />;
    case "url":
      return <Field label={def.label} name={name} id={id} defaultValue={text} placeholder={placeholder ?? "example.com"} />;
    default:
      return <Field label={def.label} name={name} id={id} defaultValue={text} placeholder={placeholder} />;
  }
}

/** All editable custom fields for a record, under their group headings (the folder text mirrors the group's name). */
/** A label still in a template's placeholder form ("[Assessment question 1]"), not yet written by the account. */
export const isPlaceholderLabel = (label: string) => /^\[[^\]]*\]$/.test(label.trim());
const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);

export function CustomFieldsSection({ defs: all, values = {} }: { defs: CustomFieldDef[]; values?: Record<string, unknown> }) {
  // Read-only fields are filled by the app (tracking), never typed in. Fields from a funnel template whose
  // question is still a placeholder are left out unless the contact already answered them.
  const defs = all.filter((d) => !d.readOnly && !(isPlaceholderLabel(d.label) && isEmpty(values[d.key])));
  if (defs.length === 0) return null;
  const groups = new Map<string, CustomFieldDef[]>();
  for (const d of defs) {
    const key = d.folder ?? "";
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  return (
    <div className="space-y-5 border-t border-line pt-4">
      {[...groups.entries()].map(([folder, list]) => (
        <div key={folder} className="space-y-4">
          <p className="text-xs font-medium tracking-wide text-muted uppercase">{folder || "Custom fields"}</p>
          {list.map((def) => (
            <CustomFieldInput key={def.id} def={def} value={values[def.key]} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Reads `cf:<key>` inputs from a submitted form into raw strings for parseCustomValues. */
export function rawCustomValues(defs: CustomFieldDef[], form: FormData): Record<string, string> {
  const raw: Record<string, string> = {};
  for (const def of defs) {
    const values = form.getAll(`cf:${def.key}`).map(String);
    if (!values.length) continue;
    raw[def.key] = def.type === "multi_select" ? values.filter(Boolean).join("\n") : (values.at(-1) ?? "");
  }
  return raw;
}
