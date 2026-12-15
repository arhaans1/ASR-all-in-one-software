/**
 * The place shown in the contact page's header: only what the contact gave us, a custom field for their city or
 * town (typed in by the team, imported, or a form answer saved on the contact). Never a guess: no IP or browser
 * location, no time zone, nothing from the person viewing the page. Read-only (tracking) fields don't count.
 */
type FieldDef = { key: string; label: string; readOnly?: boolean | null; isSystem?: boolean | null };

const KEYS = ["city", "town", "city_town", "your_city", "location_city", "address_city"];
const LABEL = /^(your\s+)?(city|town|city\s*\/\s*town|town\s*\/\s*city)(\s+name)?\??$|^(which|what)\s+city\b/i;

export function contactHeaderLocation(values: Record<string, unknown>, fields: readonly FieldDef[]): string | null {
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const own = fields.filter((f) => !f.readOnly && !f.isSystem);
  for (const key of KEYS) {
    if (!own.some((f) => f.key === key)) continue;
    const v = text(values[key]);
    if (v) return v;
  }
  for (const f of own) {
    if (!LABEL.test(f.label.trim())) continue;
    const v = text(values[f.key]);
    if (v) return v;
  }
  return null;
}
