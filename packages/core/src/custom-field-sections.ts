import type { CustomFieldDef } from "./custom-fields";
import type { CustomFieldObject } from "./field-types";

/** Custom fields arranged by group, for the contact page and the Fields settings. Safe in the browser. */

export type CustomFieldGroup = {
  id: string;
  object: CustomFieldObject;
  name: string;
  position: number;
  kind: "user" | "system";
  systemKey: string | null;
};

// ── Showing fields by group ─────────────────────────────────────────────────────────────

export type FieldSection = { group: CustomFieldGroup | null; fields: CustomFieldDef[] };

/** One section per group in group order (empty groups included), then Ungrouped (if it has fields). */
export function fieldSections(fields: CustomFieldDef[], groups: CustomFieldGroup[]): FieldSection[] {
  const known = new Set(groups.map((g) => g.id));
  const byPos = [...fields].sort((a, b) => a.position - b.position);
  const sections: FieldSection[] = [...groups]
    .sort((a, b) => a.position - b.position)
    .map((group) => ({ group, fields: byPos.filter((f) => f.groupId === group.id) }));
  const ungrouped = byPos.filter((f) => !f.groupId || !known.has(f.groupId));
  if (ungrouped.length) sections.push({ group: null, fields: ungrouped });
  return sections;
}

const isEmptyValue = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * The contact page's sections: hides empty fields (and sections left empty) when asked, and keeps
 * only fields whose label or value matches the search.
 */
export function visibleFieldSections(
  sections: FieldSection[],
  values: Record<string, unknown>,
  opts: { hideEmpty?: boolean; search?: string; format?: (def: CustomFieldDef, v: unknown) => string } = {},
): FieldSection[] {
  const q = (opts.search ?? "").trim().toLowerCase();
  const format = opts.format ?? ((_d, v) => (Array.isArray(v) ? v.join(", ") : v == null ? "" : String(v)));
  return sections
    .map((s) => ({
      ...s,
      fields: s.fields.filter((f) => {
        const v = values[f.key];
        if (opts.hideEmpty && isEmptyValue(v) && f.type !== "checkbox") return false;
        if (opts.hideEmpty && f.type === "checkbox" && v !== true) return false;
        if (!q) return true;
        return f.label.toLowerCase().includes(q) || (s.group?.name.toLowerCase().includes(q) ?? false) || format(f, v).toLowerCase().includes(q);
      }),
    }))
    .filter((s) => s.fields.length > 0 || (!opts.hideEmpty && !q));
}

