import { customValues, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { contactDisplayName } from "./contacts";
import { fieldKey, formatCustomValue, type CustomFieldDef } from "./custom-fields";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { STANDARD_CONTACT_TAGS, type MergeContext, type MergeTag } from "./merge-fields";

export { renderTemplate, unknownTags, STANDARD_CONTACT_TAGS, type MergeContext, type MergeTag } from "./merge-fields";

const MANAGE_ONLY = "Only admins can change custom values.";

/** Each client account's time zone, for {{right_now.*}} in a batch the runners send (app_service). */
export async function accountTimeZones(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, subAccountIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(subAccountIds)];
  if (!ids.length) return new Map();
  const rows = await run((tx) => tx.execute<{ id: string; timezone: string }>(sql`select * from app.account_time_zones(${`{${ids.join(",")}}`}::uuid[])`));
  return new Map(rows.map((r) => [r.id, r.timezone]));
}

/** Each client account's merge details: time zone, business name, phone and address ({{location.*}}), for the runners (app_service). */
export type AccountMergeDetails = { timezone: string; name: string; phone: string | null; address: string | null };
export async function accountMergeDetails(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, subAccountIds: string[]): Promise<Map<string, AccountMergeDetails>> {
  const ids = [...new Set(subAccountIds)];
  if (!ids.length) return new Map();
  const rows = await run((tx) =>
    tx.execute<{ id: string; timezone: string; name: string; business_phone: string | null; business_address: string | null }>(sql`select * from app.account_merge_details(${`{${ids.join(",")}}`}::uuid[])`),
  );
  return new Map(rows.map((r) => [r.id, { timezone: r.timezone, name: r.name, phone: r.business_phone, address: r.business_address }]));
}

/** {{location.*}}: the business name, phone and address (Settings → Account). Missing ones stay out (their fallbacks apply). */
export function locationMergeFields(name: string | null | undefined, phone?: string | null, address?: string | null): Record<string, string | undefined> {
  return { name: name ?? undefined, phone: phone?.trim() || undefined, address: address?.trim() || undefined };
}

export type CustomValue = { id: string; key: string; name: string; value: string; folder: string | null };

export const customValueInput = z.object({
  name: z.string().trim().min(1, "Give it a name").max(60),
  value: z.string().max(5000, "Keep it under 5,000 characters"),
  folder: z
    .string()
    .trim()
    .max(40)
    .transform((v) => v || null)
    .nullish(),
});

export async function listCustomValues(tx: UserTx, subAccountId: string): Promise<CustomValue[]> {
  return tx
    .select({ id: customValues.id, key: customValues.key, name: customValues.name, value: customValues.value, folder: customValues.folder })
    .from(customValues)
    .where(eq(customValues.subAccountId, subAccountId))
    .orderBy(asc(customValues.folder), asc(customValues.name));
}

function rethrow(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError(MANAGE_ONLY);
  if (isUniqueViolation(error)) throw new UserFacingError("A custom value with that name already exists.");
  throw error;
}

export async function createCustomValue(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  input: z.input<typeof customValueInput>,
): Promise<string> {
  const data = customValueInput.parse(input);
  try {
    const existing = await listCustomValues(tx, scope.subAccountId);
    if (existing.some((v) => v.name.toLowerCase() === data.name.toLowerCase())) {
      throw new UserFacingError("A custom value with that name already exists.");
    }
    const taken = new Set(existing.map((v) => v.key));
    const base = fieldKey(data.name);
    let key = base;
    for (let i = 2; taken.has(key); i++) key = `${base}_${i}`;
    const [row] = await tx
      .insert(customValues)
      .values({ ...scope, key, name: data.name, value: data.value, folder: data.folder ?? null })
      .returning({ id: customValues.id });
    return row!.id;
  } catch (error) {
    rethrow(error);
  }
}

/** Change a value's name, text or folder. Its merge tag ({{custom_values.<key>}}) never changes. */
export async function updateCustomValue(tx: UserTx, subAccountId: string, id: string, input: z.input<typeof customValueInput>) {
  const data = customValueInput.parse(input);
  try {
    // The same rule as adding one: two values with one name would look alike in the merge tag picker.
    const existing = await listCustomValues(tx, subAccountId);
    if (existing.some((v) => v.id !== id && v.name.toLowerCase() === data.name.toLowerCase())) {
      throw new UserFacingError("A custom value with that name already exists.");
    }
    const rows = await tx
      .update(customValues)
      .set({ name: data.name, value: data.value, folder: data.folder ?? null })
      .where(and(eq(customValues.subAccountId, subAccountId), eq(customValues.id, id)))
      .returning({ id: customValues.id });
    if (rows.length === 0) throw new UserFacingError(MANAGE_ONLY);
  } catch (error) {
    rethrow(error);
  }
}

export async function deleteCustomValue(tx: UserTx, subAccountId: string, id: string) {
  try {
    const rows = await tx
      .delete(customValues)
      .where(and(eq(customValues.subAccountId, subAccountId), eq(customValues.id, id)))
      .returning({ id: customValues.id });
    if (rows.length === 0) throw new UserFacingError(MANAGE_ONLY);
  } catch (error) {
    rethrow(error);
  }
}

type ContactLike = {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  companyName: string | null;
  customFields: Record<string, unknown>;
};

/** Everything a template can use for one contact, as display text. */
export function buildMergeContext(input: {
  contact?: ContactLike | null;
  contactFields?: CustomFieldDef[];
  values?: CustomValue[];
  locationName?: string;
  /** Settings → Account: {{location.phone}} and {{location.address}}. */
  locationPhone?: string | null;
  locationAddress?: string | null;
  agencyName?: string;
  timeZone?: string | null;
}): MergeContext {
  const ctx: MergeContext = {
    custom_values: Object.fromEntries((input.values ?? []).map((v) => [v.key, v.value])),
    location: locationMergeFields(input.locationName, input.locationPhone, input.locationAddress),
    agency: { name: input.agencyName },
    timeZone: input.timeZone,
  };
  const c = input.contact;
  if (c) {
    ctx.contact = {
      first_name: c.firstName ?? "",
      last_name: c.lastName ?? "",
      name: [c.firstName, c.lastName].filter(Boolean).join(" ") || contactDisplayName(c),
      email: c.email ?? "",
      phone: c.phone ?? "",
      phone_raw: (c.phone ?? "").replace(/[^\d+]/g, ""),
      company_name: c.companyName ?? "",
      ...Object.fromEntries((input.contactFields ?? []).map((f) => [f.key, formatCustomValue(f, c.customFields[f.key])])),
    };
  }
  return ctx;
}

/** All tags available to templates in this account, for pickers. */
export function availableMergeTags(contactFields: CustomFieldDef[], values: CustomValue[]): MergeTag[] {
  return [
    ...STANDARD_CONTACT_TAGS,
    ...contactFields.map((f) => ({ group: "Contact custom fields", label: f.label, tag: `contact.${f.key}` })),
    ...values.map((v) => ({ group: "Custom values", label: v.name, tag: `custom_values.${v.key}` })),
  ];
}
