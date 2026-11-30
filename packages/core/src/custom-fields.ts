import { contacts, customFieldDefinitions, opportunities, type UserTx } from "@asr/db";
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
  folder: string | null;
  placeholder: string | null;
};

const MANAGE_ONLY = "Only admins can change custom fields.";
const hasOptions = (type: CustomFieldType) => OPTION_FIELD_TYPES.includes(type);

const options = z
  .array(z.string().trim().min(1).max(60))
  .max(100, "Up to 100 choices")
  .transform((list) => [...new Set(list)]);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullish();

export const customFieldInput = z
  .object({
    object: z.enum(["contact", "opportunity"]).default("contact"),
    label: z.string().trim().min(1, "Give the field a name").max(60),
    type: z.enum(CUSTOM_FIELD_TYPE_KEYS),
    options: options.default([]),
    folder: optionalText(40),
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
  folder: customFieldDefinitions.folder,
  placeholder: customFieldDefinitions.placeholder,
};

export async function listCustomFields(
  tx: UserTx,
  subAccountId: string,
  object: CustomFieldObject = "contact",
): Promise<CustomFieldDef[]> {
  return tx
    .select(COLUMNS)
    .from(customFieldDefinitions)
    .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.object, object)))
    .orderBy(asc(customFieldDefinitions.position), asc(customFieldDefinitions.createdAt));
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
    const taken = new Set(existing.map((f) => f.key));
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
        folder: data.folder ?? null,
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

/** Rename a field, change its choices, folder or placeholder. The type can't change (it would break values). */
export async function updateCustomField(
  tx: UserTx,
  subAccountId: string,
  fieldId: string,
  input: { label: string; options?: string[]; folder?: string | null; placeholder?: string | null },
) {
  const label = z.string().trim().min(1, "Give the field a name").max(60).parse(input.label);
  const opts = options.parse(input.options ?? []);
  const folder = optionalText(40).parse(input.folder ?? "");
  const placeholder = optionalText(100).parse(input.placeholder ?? "");
  const [field] = await tx
    .select({ type: customFieldDefinitions.type })
    .from(customFieldDefinitions)
    .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.id, fieldId)));
  if (!field) throw new UserFacingError("That field no longer exists.");
  if (hasOptions(field.type) && opts.length === 0) throw new UserFacingError("Add at least one choice");
  try {
    const rows = await tx
      .update(customFieldDefinitions)
      .set({ label, folder: folder ?? null, placeholder: placeholder ?? null, ...(hasOptions(field.type) ? { options: opts } : {}) })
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

export type StoredCustomValue = string | number | boolean | string[];
export type CustomValueResult = { set: Record<string, StoredCustomValue>; clear: string[]; errors: string[] };

const parseNumber = (value: string) => Number(value.replace(/[,\s₹$]/g, ""));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Turns raw text inputs (from a form or a CSV) into typed custom-field values.
 * Empty inputs clear the value; unknown keys are ignored. Multi-choice inputs may be
 * separated by commas, semicolons or new lines.
 */
export function parseCustomValues(defs: CustomFieldDef[], raw: Record<string, string | undefined>): CustomValueResult {
  const out: CustomValueResult = { set: {}, clear: [], errors: [] };
  for (const def of defs) {
    if (!(def.key in raw)) continue;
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

/** How a stored custom value is shown to people. */
export function formatCustomValue(def: Pick<CustomFieldDef, "type">, value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (Array.isArray(value)) return value.join(", ");
  if (def.type === "checkbox") return value === true ? "Yes" : "No";
  if (def.type === "date" && typeof value === "string") {
    const [y, m, d] = value.split("-");
    return y && m && d ? `${d}/${m}/${y}` : value;
  }
  if (def.type === "monetary" && typeof value === "number") {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(value);
  }
  if (def.type === "number" && typeof value === "number") return value.toLocaleString("en-IN");
  return String(value);
}
