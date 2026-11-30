import { contacts, customFieldDefinitions, type UserTx } from "@asr/db";
import { and, asc, eq, max, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";

import type { CustomFieldType } from "./field-types";
export { CUSTOM_FIELD_TYPES, type CustomFieldType } from "./field-types";

export type CustomFieldDef = { id: string; key: string; label: string; type: CustomFieldType; options: string[] };

const MANAGE_ONLY = "Only admins can change custom fields.";

const options = z
  .array(z.string().trim().min(1).max(60))
  .max(50, "Up to 50 choices")
  .transform((list) => [...new Set(list)]);

export const customFieldInput = z
  .object({
    label: z.string().trim().min(1, "Give the field a name").max(60),
    type: z.enum(["text", "number", "date", "select", "checkbox", "url"]),
    options: options.default([]),
  })
  .refine((f) => f.type !== "select" || f.options.length > 0, { message: "Add at least one choice for a dropdown", path: ["options"] });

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

export async function listCustomFields(tx: UserTx, subAccountId: string): Promise<CustomFieldDef[]> {
  return tx
    .select({
      id: customFieldDefinitions.id,
      key: customFieldDefinitions.key,
      label: customFieldDefinitions.label,
      type: customFieldDefinitions.type,
      options: customFieldDefinitions.options,
    })
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.subAccountId, subAccountId))
    .orderBy(asc(customFieldDefinitions.position), asc(customFieldDefinitions.createdAt));
}

export async function createCustomField(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  input: z.input<typeof customFieldInput>,
): Promise<string> {
  const data = customFieldInput.parse(input);
  try {
    const existing = await listCustomFields(tx, scope.subAccountId);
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
      .where(eq(customFieldDefinitions.subAccountId, scope.subAccountId));
    const [row] = await tx
      .insert(customFieldDefinitions)
      .values({ ...scope, key, label: data.label, type: data.type, options: data.type === "select" ? data.options : [], position: (top ?? -1) + 1 })
      .returning({ id: customFieldDefinitions.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(MANAGE_ONLY);
    if (isUniqueViolation(error)) throw new UserFacingError("A field with that name already exists.");
    throw error;
  }
}

/** Rename a field or change a dropdown's choices. The type can't change (it would break values). */
export async function updateCustomField(
  tx: UserTx,
  subAccountId: string,
  fieldId: string,
  input: { label: string; options?: string[] },
) {
  const label = z.string().trim().min(1, "Give the field a name").max(60).parse(input.label);
  const opts = options.parse(input.options ?? []);
  const [field] = await tx
    .select({ type: customFieldDefinitions.type })
    .from(customFieldDefinitions)
    .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.id, fieldId)));
  if (!field) throw new UserFacingError("That field no longer exists.");
  if (field.type === "select" && opts.length === 0) throw new UserFacingError("Add at least one choice for a dropdown");
  try {
    const rows = await tx
      .update(customFieldDefinitions)
      .set({ label, ...(field.type === "select" ? { options: opts } : {}) })
      .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.id, fieldId)))
      .returning({ id: customFieldDefinitions.id });
    if (rows.length === 0) throw new UserFacingError(MANAGE_ONLY);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(MANAGE_ONLY);
    throw error;
  }
}

/** Deletes a field and removes its values from every contact in the sub-account. */
export async function deleteCustomField(tx: UserTx, subAccountId: string, fieldId: string) {
  try {
    const [field] = await tx
      .delete(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.id, fieldId)))
      .returning({ key: customFieldDefinitions.key });
    if (!field) throw new UserFacingError(MANAGE_ONLY);
    await tx
      .update(contacts)
      .set({ customFields: sql`${contacts.customFields} - ${field.key}::text` })
      .where(and(eq(contacts.subAccountId, subAccountId), sql`${contacts.customFields} ? ${field.key}`));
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

export type CustomValueResult = { set: Record<string, string | number | boolean>; clear: string[]; errors: string[] };

/**
 * Turns raw text inputs (from a form or a CSV) into typed custom-field values.
 * Empty inputs clear the value; unknown keys are ignored.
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
    switch (def.type) {
      case "text":
        out.set[def.key] = value.slice(0, 1000);
        break;
      case "number": {
        const n = Number(value.replace(/[,\s₹$]/g, ""));
        if (Number.isFinite(n)) out.set[def.key] = n;
        else out.errors.push(`${def.label}: "${value}" isn't a number`);
        break;
      }
      case "date": {
        const d = parseDate(value);
        if (d) out.set[def.key] = d;
        else out.errors.push(`${def.label}: "${value}" isn't a date (use 30/11/2026 or 2026-11-30)`);
        break;
      }
      case "select": {
        const match = def.options.find((o) => o.toLowerCase() === value.toLowerCase());
        if (match) out.set[def.key] = match;
        else out.errors.push(`${def.label}: "${value}" isn't one of the choices`);
        break;
      }
      case "url": {
        const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
        try {
          new URL(url);
          out.set[def.key] = url;
        } catch {
          out.errors.push(`${def.label}: "${value}" isn't a valid link`);
        }
        break;
      }
    }
  }
  return out;
}

/** How a stored custom value is shown to people. */
export function formatCustomValue(def: CustomFieldDef, value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (def.type === "checkbox") return value === true ? "Yes" : "No";
  if (def.type === "date" && typeof value === "string") {
    const [y, m, d] = value.split("-");
    return y && m && d ? `${d}/${m}/${y}` : value;
  }
  if (def.type === "number" && typeof value === "number") return value.toLocaleString("en-IN");
  return String(value);
}
