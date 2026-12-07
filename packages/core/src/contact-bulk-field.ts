import { contacts, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { BULK_LIMIT } from "./contacts";
import { listCustomFields, parseCustomValues } from "./custom-fields";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * "Update field" on the contacts list (docs/CONTACTS.md "Bulk actions"), like GoHighLevel's bulk edit: one field set to
 * the same value, or cleared, on many contacts at once. The field is Company, Source or a contact custom field
 * ("cf:<key>"); custom values are checked the same way as on a contact's page and in a CSV import. Only contacts whose
 * value actually changes are updated, so "Contact changed" automations start just for those.
 */

/** Built-in fields "Update field" can change (beside custom fields). Browser-safe copy in the table's dialog. */
export const BULK_BUILTIN_FIELDS = [
  { key: "company_name", label: "Company", max: 200 },
  { key: "source", label: "Source", max: 100 },
] as const;

const bulkIds = z.array(z.uuid()).min(1, "Select at least one contact").max(BULK_LIMIT, "Pick up to 5,000 contacts at a time");
const DENIED = "Only people who can edit contacts can update fields.";

/**
 * Sets one field to a value (null clears it) on the contacts. Returns how many contacts changed; ones that already had
 * that value, or belong to another account, are left alone.
 */
export async function bulkSetField(tx: UserTx, subAccountId: string, ids: string[], field: string, value: string | null): Promise<number> {
  const list = bulkIds.parse(ids);
  const scoped = and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, list));
  const builtin = BULK_BUILTIN_FIELDS.find((f) => f.key === field);
  try {
    if (builtin) {
      const text = (value ?? "").trim();
      if (text.length > builtin.max) throw new UserFacingError(`${builtin.label}: keep it to ${builtin.max} characters.`);
      const v = text === "" ? null : text;
      const col = builtin.key === "company_name" ? contacts.companyName : contacts.source;
      const rows = await tx
        .update(contacts)
        .set(builtin.key === "company_name" ? { companyName: v } : { source: v })
        .where(and(scoped, sql`${col} is distinct from ${v}`))
        .returning({ id: contacts.id });
      return rows.length;
    }

    if (!field.startsWith("cf:")) throw new UserFacingError("Pick a field to update.");
    const key = field.slice(3);
    const def = (await listCustomFields(tx, subAccountId)).find((d) => d.key === key);
    if (!def) throw new UserFacingError("That field no longer exists.");
    if (def.readOnly) throw new UserFacingError(`${def.label} is filled by the app and can't be changed.`);

    if (value === null) {
      const rows = await tx
        .update(contacts)
        .set({ customFields: sql`${contacts.customFields} - ${key}::text` })
        .where(and(scoped, sql`${contacts.customFields} ? ${key}`))
        .returning({ id: contacts.id });
      return rows.length;
    }
    const parsed = parseCustomValues([def], { [key]: value });
    if (parsed.errors.length) throw new UserFacingError(parsed.errors[0]!);
    if (!(key in parsed.set)) throw new UserFacingError(`Enter a value for ${def.label}, or clear it instead.`);
    const json = JSON.stringify({ [key]: parsed.set[key] });
    const rows = await tx
      .update(contacts)
      .set({ customFields: sql`${contacts.customFields} || ${json}::jsonb` })
      .where(and(scoped, sql`${contacts.customFields} -> ${key}::text is distinct from (${json}::jsonb -> ${key}::text)`))
      .returning({ id: contacts.id });
    return rows.length;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(DENIED);
    throw error;
  }
}
