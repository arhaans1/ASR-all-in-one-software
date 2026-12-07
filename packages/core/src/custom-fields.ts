import { contacts, customFieldDefinitions, customFieldGroups, opportunities, type UserTx } from "@asr/db";
import { and, asc, eq, max, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { CUSTOM_FIELD_TYPE_KEYS, OPTION_FIELD_TYPES, type CustomFieldObject, type CustomFieldType } from "./field-types";

export {
  CUSTOM_FIELD_OBJECTS,
  CUSTOM_FIELD_TYPES,
  fieldTypeLabel,
  OPTION_FIELD_TYPES,
  type CustomFieldObject,
  type CustomFieldType,
} from "./field-types";

export type CustomFieldDef = {
  id: string;
  object: CustomFieldObject;
  key: string;
  label: string;
  type: CustomFieldType;
  options: string[];
  /** The group (heading) it shows under; null = Ungrouped. */
  groupId: string | null;
  /** Old free-text grouping, kept in step with the group's name for one release. Read groupId. */
  folder: string | null;
  placeholder: string | null;
  position: number;
  /** Made by the app (can't be deleted). */
  isSystem: boolean;
  /** Filled by the app only: shown, never edited by people. */
  readOnly: boolean;
};

export const MANAGE_ONLY = "Only admins can change custom fields.";
export const SYSTEM_FIELD = "This field is made by the app and can't be deleted.";
const hasOptions = (type: CustomFieldType) => OPTION_FIELD_TYPES.includes(type);

const options = z
  .array(z.string().trim().min(1).max(200))
  .max(100, "Up to 100 choices")
  .transform((list) => [...new Set(list)]);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullish();

const groupIdInput = z
  .union([z.literal(""), z.string().uuid()])
  .nullish()
  .transform((v) => v || null);

export const customFieldInput = z
  .object({
    object: z.enum(["contact", "opportunity"]).default("contact"),
    label: z.string().trim().min(1, "Give the field a name").max(60),
    type: z.enum(CUSTOM_FIELD_TYPE_KEYS),
    options: options.default([]),
    /** The group to put it in ("" or null: Ungrouped). */
    groupId: groupIdInput,
    placeholder: optionalText(100),
  })
  .refine((f) => !hasOptions(f.type) || f.options.length > 0, { message: "Add at least one choice", path: ["options"] });

/** "Budget (₹)" → "budget". Keys are stable even if the label changes later. */
export function fieldKey(label: string): string {
  const base = label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return base || "field";
}

const COLUMNS = {
  id: customFieldDefinitions.id,
  object: customFieldDefinitions.object,
  key: customFieldDefinitions.key,
  label: customFieldDefinitions.label,
  type: customFieldDefinitions.type,
  options: customFieldDefinitions.options,
  groupId: customFieldDefinitions.groupId,
  folder: customFieldDefinitions.folder,
  placeholder: customFieldDefinitions.placeholder,
  position: customFieldDefinitions.position,
  isSystem: customFieldDefinitions.isSystem,
  readOnly: customFieldDefinitions.readOnly,
};

/** Checks a group belongs to this client account and object. */
async function assertGroup(tx: UserTx, subAccountId: string, object: CustomFieldObject, groupId: string | null) {
  if (!groupId) return;
  const [g] = await tx
    .select({ id: customFieldGroups.id })
    .from(customFieldGroups)
    .where(and(eq(customFieldGroups.subAccountId, subAccountId), eq(customFieldGroups.object, object), eq(customFieldGroups.id, groupId)));
  if (!g) throw new UserFacingError("That group no longer exists.");
}

export async function listCustomFields(
  tx: UserTx,
  subAccountId: string,
  object: CustomFieldObject = "contact",
): Promise<CustomFieldDef[]> {
  return tx
    .select(COLUMNS)
    .from(customFieldDefinitions)
    .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.object, object)))
    // People's own fields first; the app's system fields (tracking) after them.
    .orderBy(asc(customFieldDefinitions.isSystem), asc(customFieldDefinitions.position), asc(customFieldDefinitions.createdAt));
}

/** Keys a contact custom field can't take: the contact's own fields. */
export const RESERVED_CONTACT_KEYS = ["first_name", "last_name", "name", "email", "phone", "company_name", "source", "tags", "lead_score"];

/**
 * A Number contact field with this name, made now if there isn't one (e.g. "Assessment score" for a scored form).
 * Returns the existing field when one with the same name is already a Number field.
 */
export async function ensureNumberContactField(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  label: string,
): Promise<{ key: string; label: string; type: string; options: string[]; placeholder: string | null }> {
  const name = label.trim() || "Assessment score";
  const find = async () => (await listCustomFields(tx, scope.subAccountId, "contact")).find((f) => f.label.toLowerCase() === name.toLowerCase());
  const pick = (f: { key: string; label: string; type: string }) => ({ key: f.key, label: f.label, type: f.type, options: [] as string[], placeholder: null });
  const existing = await find();
  if (existing) {
    if (existing.type !== "number") throw new UserFacingError(`There's already a "${existing.label}" field that isn't a Number field. Pick another name.`);
    return pick(existing);
  }
  await createCustomField(tx, scope, { object: "contact", label: name, type: "number" });
  const made = await find();
  if (!made) throw new UserFacingError("Couldn't add the field. Try again.");
  return pick(made);
}

export async function createCustomField(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  input: z.input<typeof customFieldInput>,
): Promise<string> {
  const data = customFieldInput.parse(input);
  try {
    const existing = await listCustomFields(tx, scope.subAccountId, data.object);
    if (existing.some((f) => f.label.toLowerCase() === data.label.toLowerCase())) {
      throw new UserFacingError("A field with that name already exists.");
    }
    await assertGroup(tx, scope.subAccountId, data.object, data.groupId);
    // Contacts' own columns keep their names in filters, If / else and {{contact.*}} (e.g. "Lead score" becomes lead_score_2).
    const taken = new Set([...existing.map((f) => f.key), ...(data.object === "contact" ? RESERVED_CONTACT_KEYS : [])]);
    const base = fieldKey(data.label);
    let key = base;
    for (let i = 2; taken.has(key); i++) key = `${base}_${i}`;
    const [{ top } = { top: null }] = await tx
      .select({ top: max(customFieldDefinitions.position) })
      .from(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.subAccountId, scope.subAccountId), eq(customFieldDefinitions.object, data.object)));
    const [row] = await tx
      .insert(customFieldDefinitions)
      .values({
        ...scope,
        object: data.object,
        key,
        label: data.label,
        type: data.type,
        options: hasOptions(data.type) ? data.options : [],
        groupId: data.groupId,
        placeholder: data.placeholder ?? null,
        position: (top ?? -1) + 1,
      })
      .returning({ id: customFieldDefinitions.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(MANAGE_ONLY);
    if (isUniqueViolation(error)) throw new UserFacingError("A field with that name already exists.");
    throw error;
  }
}

/**
 * Rename a field, change its choices, group or placeholder. The type can't change (it would break
 * values). `groupId` left out keeps the field where it is; null moves it to Ungrouped.
 */
export async function updateCustomField(
  tx: UserTx,
  subAccountId: string,
  fieldId: string,
  input: { label: string; options?: string[]; groupId?: string | null; placeholder?: string | null },
) {
  const label = z.string().trim().min(1, "Give the field a name").max(60).parse(input.label);
  const opts = options.parse(input.options ?? []);
  const placeholder = optionalText(100).parse(input.placeholder ?? "");
  const [field] = await tx
    .select({ type: customFieldDefinitions.type, object: customFieldDefinitions.object })
    .from(customFieldDefinitions)
    .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.id, fieldId)));
  if (!field) throw new UserFacingError("That field no longer exists.");
  if (hasOptions(field.type) && opts.length === 0) throw new UserFacingError("Add at least one choice");
  const group = input.groupId === undefined ? {} : { groupId: groupIdInput.parse(input.groupId) };
  if (group.groupId) await assertGroup(tx, subAccountId, field.object, group.groupId);
  try {
    const rows = await tx
      .update(customFieldDefinitions)
      .set({ label, placeholder: placeholder ?? null, ...group, ...(hasOptions(field.type) ? { options: opts } : {}) })
      .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.id, fieldId)))
      .returning({ id: customFieldDefinitions.id });
    if (rows.length === 0) throw new UserFacingError(MANAGE_ONLY);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(MANAGE_ONLY);
    throw error;
  }
}

/** Deletes a field and removes its values from every contact (or deal) in the sub-account. */
export async function deleteCustomField(tx: UserTx, subAccountId: string, fieldId: string) {
  const [sys] = await tx
    .select({ isSystem: customFieldDefinitions.isSystem })
    .from(customFieldDefinitions)
    .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.id, fieldId)));
  if (sys?.isSystem) throw new UserFacingError(SYSTEM_FIELD);
  try {
    const [field] = await tx
      .delete(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.id, fieldId)))
      .returning({ key: customFieldDefinitions.key, object: customFieldDefinitions.object });
    if (!field) throw new UserFacingError(MANAGE_ONLY);
    if (field.object === "contact") {
      await tx
        .update(contacts)
        .set({ customFields: sql`${contacts.customFields} - ${field.key}::text` })
        .where(and(eq(contacts.subAccountId, subAccountId), sql`${contacts.customFields} ? ${field.key}`));
    } else {
      await tx
        .update(opportunities)
        .set({ customFields: sql`${opportunities.customFields} - ${field.key}::text` })
        .where(and(eq(opportunities.subAccountId, subAccountId), sql`${opportunities.customFields} ? ${field.key}`));
    }
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(MANAGE_ONLY);
    throw error;
  }
}

const TRUE_WORDS = new Set(["on", "true", "yes", "y", "1", "✓", "x"]);

/** Parses "2026-11-30", "30/11/2026" or "30-11-2026" (Indian day-first) into YYYY-MM-DD. */
export function parseDate(raw: string): string | null {
  const s = raw.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/** Parses "14:30", "2:30 pm", "9am" or "09:05:00" into 24-hour HH:MM. */
export function parseTime(raw: string): string | null {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?$/i.exec(raw.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ampm = m[3]?.toLowerCase().replace(/\./g, "");
  if (!m[2] && !ampm) return null; // a bare number isn't a time
  if (ampm) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (ampm === "pm" ? 12 : 0);
  }
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/**
 * Parses a date and time into YYYY-MM-DDTHH:MM (the account's local time, as typed; no time zone):
 * "2026-11-30T14:30" (a browser's date-time input), "2026-11-30 14:30", "30/11/2026 2:30 pm".
 */
export function parseDateTime(raw: string): string | null {
  const m = /^(.+?)(?:T|\s+|,\s*)(\d{1,2}(?:[:.]\d{2})?(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)$/i.exec(raw.trim());
  if (!m) return null;
  const d = parseDate(m[1]!);
  const t = parseTime(m[2]!);
  return d && t ? `${d}T${t}` : null;
}

export type StoredCustomValue = string | number | boolean | string[];

/** A text-box list holds up to this many entries, each up to LIST_ITEM_MAX characters. */
export const LIST_MAX_ITEMS = 20;
export const LIST_ITEM_MAX = 500;
/** A text-box list's entries from text: one per line (a CSV cell may also use semicolons). */
export const splitListValue = (value: string) =>
  value
    .split(/[\n;]/)
    .map((v) => v.trim())
    .filter(Boolean);
export type CustomValueResult = { set: Record<string, StoredCustomValue>; clear: string[]; errors: string[] };

const parseNumber = (value: string) => Number(value.replace(/[,\s₹$]/g, ""));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Turns raw text inputs (from a form or a CSV) into typed custom-field values.
 * Empty inputs clear the value; unknown keys are ignored. Multi-choice inputs may be
 * separated by commas, semicolons or new lines; text-box list entries by new lines or semicolons.
 * Read-only fields (filled by the app) are skipped.
 */
export function parseCustomValues(defs: CustomFieldDef[], raw: Record<string, string | undefined>): CustomValueResult {
  const out: CustomValueResult = { set: {}, clear: [], errors: [] };
  for (const def of defs) {
    if (!(def.key in raw) || def.readOnly) continue;
    const value = (raw[def.key] ?? "").trim();
    if (def.type === "checkbox") {
      out.set[def.key] = TRUE_WORDS.has(value.toLowerCase());
      continue;
    }
    if (value === "") {
      out.clear.push(def.key);
      continue;
    }
    const bad = (why: string) => out.errors.push(`${def.label}: "${value}" ${why}`);
    switch (def.type) {
      case "text":
        out.set[def.key] = value.slice(0, 1000);
        break;
      case "textarea":
        out.set[def.key] = value.slice(0, 10_000);
        break;
      case "email":
        if (EMAIL_RE.test(value)) out.set[def.key] = value.toLowerCase();
        else bad("isn't a valid email");
        break;
      case "phone": {
        const digits = value.replace(/\D/g, "");
        if (digits.length >= 6 && digits.length <= 15 && /^[+\d\s().-]+$/.test(value)) out.set[def.key] = value;
        else bad("isn't a valid phone number");
        break;
      }
      case "number":
      case "monetary": {
        const n = parseNumber(value);
        if (Number.isFinite(n)) out.set[def.key] = def.type === "monetary" ? Math.round(n * 100) / 100 : n;
        else bad("isn't a number");
        break;
      }
      case "date": {
        const d = parseDate(value);
        if (d) out.set[def.key] = d;
        else bad("isn't a date (use 30/11/2026 or 2026-11-30)");
        break;
      }
      case "time": {
        const t = parseTime(value);
        if (t) out.set[def.key] = t;
        else bad("isn't a time (use 14:30 or 2:30 pm)");
        break;
      }
      case "datetime": {
        const dt = parseDateTime(value);
        if (dt) out.set[def.key] = dt;
        else bad("isn't a date and time (use 30/11/2026 14:30 or 2026-11-30 14:30)");
        break;
      }
      case "select":
      case "radio": {
        const match = def.options.find((o) => o.toLowerCase() === value.toLowerCase());
        if (match) out.set[def.key] = match;
        else bad("isn't one of the choices");
        break;
      }
      case "multi_select": {
        const picked = value
          .split(/[,;\n]/)
          .map((v) => v.trim())
          .filter(Boolean);
        const matched = picked.map((p) => def.options.find((o) => o.toLowerCase() === p.toLowerCase()));
        const unknown = picked.filter((_, i) => !matched[i]);
        if (unknown.length) out.errors.push(`${def.label}: "${unknown.join(", ")}" isn't one of the choices`);
        else out.set[def.key] = [...new Set(matched as string[])];
        break;
      }
      case "list": {
        const items = [...new Set(splitListValue(value))];
        if (items.length > LIST_MAX_ITEMS) out.errors.push(`${def.label}: up to ${LIST_MAX_ITEMS} entries`);
        else if (items.some((i) => i.length > LIST_ITEM_MAX)) out.errors.push(`${def.label}: keep each entry to ${LIST_ITEM_MAX} characters`);
        else out.set[def.key] = items;
        break;
      }
      case "url": {
        const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
        try {
          new URL(url);
          out.set[def.key] = url;
        } catch {
          bad("isn't a valid link");
        }
        break;
      }
    }
  }
  return out;
}

/**
 * A form question's answer, already checked against the question (its choices, a number, a date),
 * as the value stored on the contact field it's saved to ("Save answers on the contact"). The field's
 * own choices aren't re-checked: new choices are added to it when the form is saved. Null: nothing to store.
 */
export function answerToCustomValue(def: Pick<CustomFieldDef, "type">, answer: string | string[]): StoredCustomValue | null {
  const list = (Array.isArray(answer) ? answer : [answer]).map((v) => v.trim()).filter(Boolean);
  const str = list.join(", ");
  if (!str) return null;
  switch (def.type) {
    case "multi_select":
      return [...new Set(list.map((v) => v.slice(0, 200)))].slice(0, 100);
    case "list":
      return [...new Set(list.flatMap(splitListValue).map((v) => v.slice(0, LIST_ITEM_MAX)))].slice(0, LIST_MAX_ITEMS);
    case "number":
    case "monetary": {
      const n = parseNumber(str);
      if (!Number.isFinite(n)) return null;
      return def.type === "monetary" ? Math.round(n * 100) / 100 : n;
    }
    case "date": {
      const d = parseDate(str);
      if (d) return d;
      const t = Date.parse(str);
      return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
    }
    case "time":
      return parseTime(str);
    case "datetime":
      return parseDateTime(str);
    case "checkbox":
      return TRUE_WORDS.has(str.toLowerCase());
    case "textarea":
      return str.slice(0, 10_000);
    default:
      return str.slice(0, 1000);
  }
}

/** "14:30" → "2:30 pm" (how times read in India). */
function formatTime(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/** How a stored custom value is shown to people. */
export function formatCustomValue(def: Pick<CustomFieldDef, "type">, value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (Array.isArray(value)) return value.join(", ");
  if (def.type === "checkbox") return value === true ? "Yes" : "No";
  if (def.type === "date" && typeof value === "string") {
    const [y, m, d] = value.split("-");
    return y && m && d ? `${d}/${m}/${y}` : value;
  }
  if (def.type === "time" && typeof value === "string") return formatTime(value);
  if (def.type === "datetime" && typeof value === "string") {
    const [date, time] = value.split("T");
    const [y, m, d] = (date ?? "").split("-");
    return y && m && d && time ? `${d}/${m}/${y} ${formatTime(time)}` : value;
  }
  if (def.type === "monetary" && typeof value === "number") {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(value);
  }
  if (def.type === "number" && typeof value === "number") return value.toLocaleString("en-IN");
  return String(value);
}
