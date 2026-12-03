import { z } from "zod";

/**
 * Contact filters (docs/CONTACTS.md): the contacts list's search and filters, and what a smart list saves.
 * Browser-safe: the list page builds them in the browser and passes them in the address (`f=`).
 */

/** Contact columns a field condition can test; anything else is a custom field key (tracking fields included, e.g. utm_source). */
export const STANDARD_FILTER_FIELDS = { first_name: "First name", last_name: "Last name", email: "Email", phone: "Phone", company_name: "Company", source: "Source" } as const;
export const FIELD_OPS = ["is", "is_not", "contains", "empty", "not_empty"] as const;
export type FieldOp = (typeof FIELD_OPS)[number];
export const FIELD_OP_LABELS: Record<FieldOp, string> = { is: "is", is_not: "is not", contains: "contains", empty: "is empty", not_empty: "is not empty" };

const tag = z.string().trim().min(1).max(50);
const tags = z.array(tag).max(20).optional();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31").optional();
const blankToUndef = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

export const fieldConditionSchema = z.object({
  key: z.string().regex(/^[a-z0-9_]{1,64}$/, "Pick a field"),
  op: z.enum(FIELD_OPS),
  value: z.string().trim().max(200).default(""),
});
export type FieldCondition = z.infer<typeof fieldConditionSchema>;

export const contactFilterSchema = z.object({
  q: z.preprocess(blankToUndef, z.string().trim().max(200).optional()),
  /** Has every one of these tags. */
  tagsAll: tags,
  /** Has at least one of these tags. */
  tagsAny: tags,
  /** Has none of these tags. */
  tagsNone: tags,
  source: z.preprocess(blankToUndef, z.string().trim().max(100).optional()),
  /** Added on or after / on or before (India time). */
  createdFrom: z.preprocess(blankToUndef, day),
  createdTo: z.preprocess(blankToUndef, day),
  /** Added in the last N days. */
  createdWithinDays: z.preprocess(blankToUndef, z.coerce.number().int().min(1).max(3650).optional()),
  has: z.array(z.enum(["email", "phone"])).max(2).optional(),
  missing: z.array(z.enum(["email", "phone"])).max(2).optional(),
  /** Can get marketing email: has an email, not unsubscribed, no bounce or spam complaint. */
  emailable: z.boolean().optional(),
  /** "none" for no owner, or a person's id. */
  owner: z.preprocess(blankToUndef, z.union([z.literal("none"), z.uuid()]).optional()),
  fields: z.array(fieldConditionSchema).max(10).optional(),
});
export type ContactFilter = z.infer<typeof contactFilterSchema>;

/** A filter with empty parts removed (so saved lists and addresses stay short). */
export function cleanFilter(input: unknown): ContactFilter {
  const parsed = contactFilterSchema.catch({}).parse(input ?? {});
  const out: ContactFilter = {};
  for (const [k, v] of Object.entries(parsed) as [keyof ContactFilter, unknown][]) {
    if (v === undefined || v === null || v === false || (Array.isArray(v) && v.length === 0)) continue;
    (out as Record<string, unknown>)[k] = Array.isArray(v) && k.startsWith("tags") ? [...new Set(v as string[])] : v;
  }
  return out;
}

export const isEmptyFilter = (f: ContactFilter) => Object.keys(cleanFilter(f)).length === 0;

function b64urlEncode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s: string): string | null {
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** The filter for the address bar (`f=`); "" when there's nothing to filter. */
export function encodeFilter(f: ContactFilter): string {
  const c = cleanFilter(f);
  return Object.keys(c).length ? b64urlEncode(JSON.stringify(c)) : "";
}

export function decodeFilter(raw: string | null | undefined): ContactFilter {
  if (!raw || raw.length > 6000) return {};
  const json = b64urlDecode(raw);
  if (!json) return {};
  try {
    return cleanFilter(JSON.parse(json));
  } catch {
    return {};
  }
}

/** Short descriptions of a filter's parts, for chips ("Tag: vip", "Added in the last 7 days"). */
export function describeFilter(f: ContactFilter, labels: { field?: (key: string) => string; person?: (id: string) => string } = {}): string[] {
  const out: string[] = [];
  const field = (k: string) => (STANDARD_FILTER_FIELDS as Record<string, string>)[k] ?? labels.field?.(k) ?? k;
  if (f.q) out.push(`Search: ${f.q}`);
  if (f.tagsAll?.length) out.push(`${f.tagsAll.length > 1 ? "All tags" : "Tag"}: ${f.tagsAll.join(", ")}`);
  if (f.tagsAny?.length) out.push(`Any tag: ${f.tagsAny.join(", ")}`);
  if (f.tagsNone?.length) out.push(`Without tag: ${f.tagsNone.join(", ")}`);
  if (f.source) out.push(`Source: ${f.source}`);
  if (f.createdWithinDays) out.push(`Added in the last ${f.createdWithinDays} day${f.createdWithinDays === 1 ? "" : "s"}`);
  if (f.createdFrom) out.push(`Added from ${f.createdFrom}`);
  if (f.createdTo) out.push(`Added until ${f.createdTo}`);
  for (const h of f.has ?? []) out.push(`Has ${h}`);
  for (const m of f.missing ?? []) out.push(`No ${m}`);
  if (f.emailable) out.push("Can get marketing email");
  if (f.owner) out.push(f.owner === "none" ? "No owner" : `Owner: ${labels.person?.(f.owner) ?? "someone"}`);
  for (const c of f.fields ?? []) out.push(`${field(c.key)} ${FIELD_OP_LABELS[c.op]}${c.op === "empty" || c.op === "not_empty" ? "" : ` "${c.value}"`}`);
  return out;
}
