import { z } from "zod";
import { LIFECYCLE_LABELS, LIFECYCLE_STAGES } from "./contact-lifecycle";
import { DATE_PRESETS, datePreset, REPORT_PRESETS } from "./date-range";

/**
 * Contact filters (docs/CONTACTS.md): the contacts list's search and filters, and what a smart list saves.
 * Browser-safe: the list page builds them in the browser and passes them in the address (`f=`).
 */

/** Contact columns a field condition can test; anything else is a custom field key (tracking fields included, e.g. utm_source). */
export const STANDARD_FILTER_FIELDS = { first_name: "First name", last_name: "Last name", email: "Email", phone: "Phone", company_name: "Company", source: "Source", lead_score: "Lead score" } as const;
export const FIELD_OPS = ["is", "is_not", "contains", "empty", "not_empty", "before", "after", "gt", "lt"] as const;
export type FieldOp = (typeof FIELD_OPS)[number];
export const FIELD_OP_LABELS: Record<FieldOp, string> = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  empty: "is empty",
  not_empty: "is not empty",
  before: "is before",
  after: "is after",
  gt: "is more than",
  lt: "is less than",
};
/** Conditions without a value. */
export const VALUELESS_OPS: readonly FieldOp[] = ["empty", "not_empty"];
/** Date, date-and-time and time fields compare in order with before / after; numbers and amounts with more / less than. */
export const DATE_OPS: readonly FieldOp[] = ["before", "after"];
export const NUMBER_OPS: readonly FieldOp[] = ["gt", "lt"];
const DATE_TYPES = ["date", "datetime", "time"];
const NUMBER_TYPES = ["number", "monetary"];

/** The conditions that make sense for a field of this type (standard fields and unknown keys are text). */
export function fieldOpsFor(type: string | undefined): FieldOp[] {
  if (type === "lead_score") return ["gt", "lt", "is", "is_not"];
  const base: FieldOp[] = ["is", "is_not", "contains", "empty", "not_empty"];
  if (type && DATE_TYPES.includes(type)) return ["before", "after", "is", "is_not", "empty", "not_empty"];
  if (type && NUMBER_TYPES.includes(type)) return ["gt", "lt", "is", "is_not", "empty", "not_empty"];
  return base;
}

/** What a before / after value compares as: a day, a day and time, or a time of day; null if it's none of them. */
export function dateCompareKind(value: string): "date" | "datetime" | "time" | null {
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return "date";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return "datetime";
  if (/^\d{2}:\d{2}$/.test(v)) return "time";
  return null;
}
export const isNumberValue = (value: string) => /^-?\d+(\.\d+)?$/.test(value.trim());

export const DEAL_STATUSES = ["open", "won", "lost", "abandoned"] as const;
export const DEAL_STATUS_LABELS: Record<(typeof DEAL_STATUSES)[number], string> = { open: "open", won: "won", lost: "lost", abandoned: "abandoned" };

/**
 * Deals (opportunities): contacts with a deal (or, with `none`, without one) matching every part given:
 * a pipeline, a stage of it, a status. `{}` is "has any deal", `{ none: true }` "has no deal".
 */
export const dealConditionSchema = z.object({
  pipelineId: z.uuid().optional(),
  stageId: z.uuid().optional(),
  status: z.enum(DEAL_STATUSES).optional(),
  none: z.boolean().optional(),
});
export type DealCondition = z.infer<typeof dealConditionSchema>;

/**
 * Custom object records (docs/CONTACTS.md "Custom objects"): contacts with a linked record of the object (or, with
 * `none`, without one); `key` / `value` = only records whose field (by key, "$name" = the record's name) is that value
 * (any case; one of a multi-choice field's choices counts).
 */
export const recordConditionSchema = z.object({
  objectId: z.uuid(),
  none: z.boolean().optional(),
  key: z.string().regex(/^(\$name|[a-z0-9_]{1,40})$/).optional(),
  value: z.string().trim().max(200).optional(),
});
export type RecordCondition = z.infer<typeof recordConditionSchema>;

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
  /** When it was added, as a preset that keeps moving ("this_week", "30d"; date-range.ts), in the account's time zone. */
  createdPreset: z.preprocess((v) => datePreset(v) ?? undefined, z.enum(REPORT_PRESETS).optional().catch(undefined)),
  /** Added on or after / on or before (the account's time zone). */
  createdFrom: z.preprocess(blankToUndef, day),
  createdTo: z.preprocess(blankToUndef, day),
  /** Added in the last N days. */
  createdWithinDays: z.preprocess(blankToUndef, z.coerce.number().int().min(1).max(3650).optional()),
  has: z.array(z.enum(["email", "phone"])).max(2).optional(),
  missing: z.array(z.enum(["email", "phone"])).max(2).optional(),
  /** Can get marketing email: has an email, not unsubscribed, no bounce or spam complaint, email Do not disturb off. */
  emailable: z.boolean().optional(),
  /** Do not disturb is on for any of these channels. */
  dnd: z.array(z.enum(["email", "whatsapp"])).max(2).optional(),
  /** "none" for no owner, or a person's id. */
  owner: z.preprocess(blankToUndef, z.union([z.literal("none"), z.uuid()]).optional()),
  fields: z.array(fieldConditionSchema).max(10).optional(),
  deal: dealConditionSchema.optional(),
  record: recordConditionSchema.optional(),
  /** Lifecycle stage is any of these (set from payments and deals; contact-lifecycle.ts). */
  stages: z.array(z.enum(LIFECYCLE_STAGES)).max(4).optional(),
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
export function describeFilter(
  f: ContactFilter,
  labels: {
    field?: (key: string) => string;
    person?: (id: string) => string;
    pipeline?: (id: string) => string;
    stage?: (id: string) => string;
    /** The object's singular name, and a field's label (key "$name" = the record's name label). */
    object?: (id: string) => string;
    objectField?: (objectId: string, key: string) => string;
  } = {},
): string[] {
  const out: string[] = [];
  const field = (k: string) => (STANDARD_FILTER_FIELDS as Record<string, string>)[k] ?? labels.field?.(k) ?? k;
  if (f.q) out.push(`Search: ${f.q}`);
  if (f.tagsAll?.length) out.push(`${f.tagsAll.length > 1 ? "All tags" : "Tag"}: ${f.tagsAll.join(", ")}`);
  if (f.tagsAny?.length) out.push(`Any tag: ${f.tagsAny.join(", ")}`);
  if (f.tagsNone?.length) out.push(`Without tag: ${f.tagsNone.join(", ")}`);
  if (f.source) out.push(`Source: ${f.source}`);
  if (f.createdPreset) out.push(`Added: ${DATE_PRESETS[f.createdPreset]}`);
  if (f.createdWithinDays) out.push(`Added in the last ${f.createdWithinDays} day${f.createdWithinDays === 1 ? "" : "s"}`);
  if (f.createdFrom) out.push(`Added from ${f.createdFrom}`);
  if (f.createdTo) out.push(`Added until ${f.createdTo}`);
  for (const h of f.has ?? []) out.push(`Has ${h}`);
  for (const m of f.missing ?? []) out.push(`No ${m}`);
  if (f.emailable) out.push("Can get marketing email");
  for (const c of f.dnd ?? []) out.push(`Do not disturb: ${c === "email" ? "email" : "WhatsApp"}`);
  if (f.stages?.length) out.push(`Lifecycle stage: ${f.stages.map((st) => LIFECYCLE_LABELS[st]).join(" or ")}`);
  if (f.owner) out.push(f.owner === "none" ? "No owner" : `Owner: ${labels.person?.(f.owner) ?? "someone"}`);
  if (f.deal) {
    const d = f.deal;
    const where = [d.pipelineId ? ` in ${labels.pipeline?.(d.pipelineId) ?? "a pipeline"}` : "", d.stageId ? ` › ${labels.stage?.(d.stageId) ?? "a stage"}` : ""].join("");
    const status = d.status ? DEAL_STATUS_LABELS[d.status] : "";
    out.push(`${d.none ? "No" : /^[aeiou]/.test(status) ? "Has an" : "Has a"}${status ? ` ${status}` : ""} deal${where}`);
  }
  if (f.record) {
    const r = f.record;
    const name = labels.object?.(r.objectId) ?? "custom object";
    const where = r.key && r.value ? ` with ${labels.objectField?.(r.objectId, r.key) ?? r.key} "${r.value}"` : "";
    out.push(`${r.none ? "No" : /^[aeiou]/i.test(name) ? "Has an" : "Has a"} ${name} record${where}`);
  }
  for (const c of f.fields ?? []) out.push(`${field(c.key)} ${FIELD_OP_LABELS[c.op]}${VALUELESS_OPS.includes(c.op) ? "" : ` "${c.value}"`}`);
  return out;
}
