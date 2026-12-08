import {
  companies,
  contacts,
  customObjectRecordCompanies,
  customObjectRecordContacts,
  customObjectRecordDeals,
  customObjectRecords,
  customObjects,
  opportunities,
  profiles,
  type CustomObjectField,
  type UserTx,
} from "@asr/db";
import { and, asc, count, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { contactDisplayName } from "./contacts";
import { fieldKey, parseCustomValues, type CustomFieldDef } from "./custom-fields";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { CUSTOM_FIELD_TYPE_KEYS, OPTION_FIELD_TYPES, type CustomFieldType } from "./field-types";

/**
 * Custom objects (docs/CONTACTS.md "Custom objects"), like GoHighLevel's: record types an account defines itself
 * (Properties, Vehicles, Policies…), each with a name and its own fields (the same types as contact custom fields).
 * Records link to any number of contacts, deals and companies, and can be imported from a CSV file. Admins define
 * objects; records follow the contacts permissions.
 */

export const MAX_OBJECTS = 20;
export const MAX_OBJECT_FIELDS = 50;
const ADMINS_ONLY = "Only admins can change custom objects.";
const NOT_ALLOWED = "You don't have permission to change these records.";
const uuidRe = /^[0-9a-f-]{36}$/i;

export type { CustomObjectField };

const name = (what: string) => z.string().trim().min(1, `Enter the ${what}`).max(40);

export const customObjectInput = z.object({
  name: name("name (one, like “Property”)"),
  pluralName: name("plural name (like “Properties”)"),
  description: z
    .string()
    .trim()
    .max(500)
    .nullish()
    .transform((v) => v || null),
  primaryLabel: z
    .string()
    .trim()
    .max(40)
    .nullish()
    .transform((v) => v || "Name"),
});
export type CustomObjectInput = z.input<typeof customObjectInput>;

export const objectFieldInput = z
  .object({
    /** Keep an existing field's key (its values stay); new fields get one from the label. */
    key: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(),
    label: z.string().trim().min(1, "Give each field a name").max(60),
    type: z.enum(CUSTOM_FIELD_TYPE_KEYS),
    options: z
      .array(z.string().trim().min(1).max(200))
      .max(100, "Up to 100 choices")
      .default([])
      .transform((l) => [...new Set(l)]),
  })
  .refine((f) => !OPTION_FIELD_TYPES.includes(f.type) || f.options.length > 0, { message: "Add at least one choice", path: ["options"] });
export type ObjectFieldInput = z.input<typeof objectFieldInput>;

function friendly(admin: boolean) {
  return (error: unknown): never => {
    if (isUniqueViolation(error)) throw new UserFacingError(admin ? "There's already an object with that name in this account." : "That's already linked.");
    if (isPermissionDenied(error)) throw new UserFacingError(admin ? ADMINS_ONLY : NOT_ALLOWED);
    throw error;
  };
}

/** An object's fields as custom-field definitions (for the shared inputs, parsing and formatting). */
export function objectFieldDefs(fields: CustomObjectField[]): CustomFieldDef[] {
  return fields.map((f, i) => ({
    id: f.key,
    object: "contact",
    key: f.key,
    label: f.label,
    type: f.type as CustomFieldType,
    options: f.options ?? [],
    groupId: null,
    folder: null,
    placeholder: null,
    position: i,
    isSystem: false,
    readOnly: false,
  }));
}

/** "Properties" → "property"; unique in the account. */
async function objectKey(tx: UserTx, subAccountId: string, singular: string) {
  const base = (fieldKey(singular).replace(/^[^a-z]+/, "") || "object").slice(0, 36);
  const taken = new Set(
    (await tx.select({ key: customObjects.key }).from(customObjects).where(eq(customObjects.subAccountId, subAccountId))).map((r) => r.key),
  );
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
  throw new UserFacingError("Pick a different name.");
}

/** The account's custom objects, with how many records each has. */
export async function listCustomObjects(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: customObjects.id,
      key: customObjects.key,
      name: customObjects.name,
      pluralName: customObjects.pluralName,
      description: customObjects.description,
      primaryLabel: customObjects.primaryLabel,
      fields: customObjects.fields,
      records: sql<number>`(select count(*)::int from ${customObjectRecords} r where r.object_id = custom_objects.id)`,
    })
    .from(customObjects)
    .where(eq(customObjects.subAccountId, subAccountId))
    .orderBy(asc(sql`lower(${customObjects.pluralName})`));
}

/** One object by id or key. */
export async function getCustomObject(tx: UserTx, subAccountId: string, idOrKey: string) {
  const [row] = await tx
    .select()
    .from(customObjects)
    .where(and(eq(customObjects.subAccountId, subAccountId), uuidRe.test(idOrKey) ? eq(customObjects.id, idOrKey) : eq(customObjects.key, idOrKey)));
  return row ?? null;
}

async function requireObject(tx: UserTx, subAccountId: string, idOrKey: string) {
  const o = await getCustomObject(tx, subAccountId, idOrKey);
  if (!o) throw new UserFacingError("No custom object with that id in this account.");
  return o;
}

/** Turns field inputs into stored fields: existing keys kept (and their type, so stored values still fit), new keys made unique. */
function buildFields(input: ObjectFieldInput[], existing: CustomObjectField[]): CustomObjectField[] {
  const list = z.array(objectFieldInput).max(MAX_OBJECT_FIELDS, `Up to ${MAX_OBJECT_FIELDS} fields`).parse(input);
  const old = new Map(existing.map((f) => [f.key, f]));
  const used = new Set<string>();
  const labels = new Set<string>();
  return list.map((f) => {
    const label = f.label.toLowerCase();
    if (labels.has(label)) throw new UserFacingError(`Two fields are called “${f.label}”. Give each field its own name.`);
    labels.add(label);
    const prev = f.key ? old.get(f.key) : undefined;
    if (prev && prev.type !== f.type) throw new UserFacingError(`“${f.label}” can't change type. Add a new field instead.`);
    let key = prev?.key ?? fieldKey(f.label);
    if (!prev) {
      const base = key;
      for (let i = 2; used.has(key) || old.has(key); i++) key = `${base}_${i}`.slice(0, 40);
    }
    used.add(key);
    return { key, label: f.label, type: f.type, options: OPTION_FIELD_TYPES.includes(f.type) ? f.options : [] };
  });
}

/** Adds an object (admins). Returns its id. */
export async function createCustomObject(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  input: CustomObjectInput & { fields?: ObjectFieldInput[] },
) {
  const data = customObjectInput.parse(input);
  const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(customObjects).where(eq(customObjects.subAccountId, scope.subAccountId));
  if (n >= MAX_OBJECTS) throw new UserFacingError(`An account can have up to ${MAX_OBJECTS} custom objects.`);
  const fields = buildFields(input.fields ?? [], []);
  const key = await objectKey(tx, scope.subAccountId, data.name);
  const [row] = await tx
    .insert(customObjects)
    .values({ ...scope, ...data, key, fields })
    .returning({ id: customObjects.id })
    .catch(friendly(true));
  return row!.id;
}

/** Changes an object's names and description (admins). */
export async function updateCustomObject(tx: UserTx, subAccountId: string, objectId: string, input: CustomObjectInput) {
  const data = customObjectInput.parse(input);
  const rows = await tx
    .update(customObjects)
    .set(data)
    .where(and(eq(customObjects.subAccountId, subAccountId), eq(customObjects.id, objectId)))
    .returning({ id: customObjects.id })
    .catch(friendly(true));
  if (!rows.length) throw new UserFacingError(ADMINS_ONLY);
}

/** Replaces an object's fields (admins). Fields keep their key (and values) when passed back with it; removed fields' values are hidden. */
export async function setCustomObjectFields(tx: UserTx, subAccountId: string, objectId: string, input: ObjectFieldInput[]) {
  const o = await requireObject(tx, subAccountId, objectId);
  const fields = buildFields(input, o.fields);
  const rows = await tx
    .update(customObjects)
    .set({ fields })
    .where(and(eq(customObjects.subAccountId, subAccountId), eq(customObjects.id, o.id)))
    .returning({ id: customObjects.id })
    .catch(friendly(true));
  if (!rows.length) throw new UserFacingError(ADMINS_ONLY);
  return fields;
}

/** Deletes an object and all its records (admins). */
export async function deleteCustomObject(tx: UserTx, subAccountId: string, objectId: string) {
  const rows = await tx
    .delete(customObjects)
    .where(and(eq(customObjects.subAccountId, subAccountId), eq(customObjects.id, objectId)))
    .returning({ id: customObjects.id })
    .catch(friendly(true));
  if (!rows.length) throw new UserFacingError(ADMINS_ONLY);
}

/** An object's records (name search), newest first, with how many contacts each is linked to (that the person can see). */
export async function listObjectRecords(tx: UserTx, subAccountId: string, objectId: string, opts: { q?: string; limit?: number } = {}) {
  const q = opts.q?.trim();
  const where = [eq(customObjectRecords.subAccountId, subAccountId), eq(customObjectRecords.objectId, objectId)];
  if (q) where.push(ilike(customObjectRecords.name, `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`));
  return tx
    .select({
      id: customObjectRecords.id,
      name: customObjectRecords.name,
      values: customObjectRecords.values,
      ownerName: sql<string | null>`(select coalesce(nullif(p.full_name, ''), p.email) from ${profiles} p where p.id = custom_object_records.owner_user_id)`,
      contacts: sql<number>`(select count(*)::int from ${customObjectRecordContacts} l where l.record_id = custom_object_records.id)`,
      createdAt: customObjectRecords.createdAt,
      updatedAt: customObjectRecords.updatedAt,
    })
    .from(customObjectRecords)
    .where(and(...where))
    .orderBy(desc(customObjectRecords.createdAt))
    .limit(Math.min(opts.limit ?? 500, 1000));
}

/** Most records an export downloads. */
export const OBJECT_EXPORT_MAX_ROWS = 10000;

/**
 * Every record of an object for "Export CSV" (docs/CONTACTS.md "Custom objects"), newest first, up to 10,000: name,
 * values, the first linked contact's email and phone (so the file imports back) and every linked contact's name.
 */
export async function exportObjectRecords(tx: UserTx, subAccountId: string, objectId: string) {
  const o = await requireObject(tx, subAccountId, objectId);
  const rows = await tx
    .select({
      name: customObjectRecords.name,
      values: customObjectRecords.values,
      email: sql<string | null>`(select c.email from ${customObjectRecordContacts} l join ${contacts} c on c.id = l.contact_id
        where l.record_id = custom_object_records.id order by l.created_at, c.id limit 1)`,
      phone: sql<string | null>`(select c.phone from ${customObjectRecordContacts} l join ${contacts} c on c.id = l.contact_id
        where l.record_id = custom_object_records.id order by l.created_at, c.id limit 1)`,
      people: sql<string[]>`coalesce((select array_agg(coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, c.phone, '') order by l.created_at, c.id)
        from ${customObjectRecordContacts} l join ${contacts} c on c.id = l.contact_id where l.record_id = custom_object_records.id), '{}')`,
      createdAt: customObjectRecords.createdAt,
    })
    .from(customObjectRecords)
    .where(and(eq(customObjectRecords.subAccountId, subAccountId), eq(customObjectRecords.objectId, o.id)))
    .orderBy(desc(customObjectRecords.createdAt), desc(customObjectRecords.id))
    .limit(OBJECT_EXPORT_MAX_ROWS);
  return { object: o, rows };
}

/** One record with its object and linked contacts. */
export async function getObjectRecord(tx: UserTx, subAccountId: string, recordId: string) {
  if (!uuidRe.test(recordId)) return null;
  const [record] = await tx
    .select()
    .from(customObjectRecords)
    .where(and(eq(customObjectRecords.subAccountId, subAccountId), eq(customObjectRecords.id, recordId)));
  if (!record) return null;
  const [object] = await tx.select().from(customObjects).where(eq(customObjects.id, record.objectId));
  const people = await tx
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone })
    .from(customObjectRecordContacts)
    .innerJoin(contacts, eq(contacts.id, customObjectRecordContacts.contactId))
    .where(eq(customObjectRecordContacts.recordId, record.id))
    .orderBy(asc(contacts.firstName), asc(contacts.lastName))
    .limit(500);
  // Deals and companies show only when the person can see them (their own policies apply through the join).
  const deals = await tx
    .select({ id: opportunities.id, title: opportunities.title, value: opportunities.value, currency: opportunities.currency, status: opportunities.status })
    .from(customObjectRecordDeals)
    .innerJoin(opportunities, eq(opportunities.id, customObjectRecordDeals.opportunityId))
    .where(eq(customObjectRecordDeals.recordId, record.id))
    .orderBy(desc(opportunities.createdAt))
    .limit(500);
  const firms = await tx
    .select({ id: companies.id, name: companies.name })
    .from(customObjectRecordCompanies)
    .innerJoin(companies, eq(companies.id, customObjectRecordCompanies.companyId))
    .where(eq(customObjectRecordCompanies.recordId, record.id))
    .orderBy(asc(sql`lower(${companies.name})`))
    .limit(500);
  return {
    ...record,
    object: object!,
    contacts: people.map((p) => ({ ...p, name: contactDisplayName(p) })),
    deals: deals.map((d) => ({ ...d, value: Number(d.value) })),
    companies: firms,
  };
}

const recordName = z.string().trim().min(1, "Enter a name").max(200);

/**
 * Field values from text (form inputs, the MCP connector, the "save_object_record" automation step): keyed by field
 * key or label; empty clears. Returns the
 * values to store, or throws the first problem.
 */
export function objectRecordValues(fields: CustomObjectField[], current: Record<string, unknown>, raw: Record<string, string | undefined> = {}) {
  const defs = objectFieldDefs(fields);
  const byLabel = new Map(defs.map((d) => [d.label.toLowerCase(), d.key]));
  const keyed: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = defs.some((d) => d.key === k) ? k : byLabel.get(k.toLowerCase());
    if (!key) throw new UserFacingError(`There's no field called “${k}” on this object.`);
    keyed[key] = v;
  }
  const parsed = parseCustomValues(defs, keyed);
  if (parsed.errors.length) throw new UserFacingError(parsed.errors[0]!);
  const next: Record<string, unknown> = { ...current, ...parsed.set };
  for (const k of parsed.clear) delete next[k];
  return next;
}

/** Adds a record (and links it to contacts). Returns its id. */
export async function createObjectRecord(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  objectId: string,
  input: { name: string; values?: Record<string, string | undefined>; contactIds?: string[] },
) {
  const o = await requireObject(tx, scope.subAccountId, objectId);
  const values = objectRecordValues(o.fields, {}, input.values);
  const [row] = await tx
    .insert(customObjectRecords)
    .values({ ...scope, objectId: o.id, name: recordName.parse(input.name), values })
    .returning({ id: customObjectRecords.id })
    .catch(friendly(false));
  if (input.contactIds?.length) await linkRecordContacts(tx, scope, row!.id, input.contactIds);
  return row!.id;
}

/** Changes a record's name and/or field values (only the fields passed). */
export async function updateObjectRecord(
  tx: UserTx,
  subAccountId: string,
  recordId: string,
  input: { name?: string; values?: Record<string, string | undefined> },
) {
  const r = await getObjectRecord(tx, subAccountId, recordId);
  if (!r) throw new UserFacingError("No record with that id in this account.");
  const values = objectRecordValues(r.object.fields, r.values, input.values);
  const rows = await tx
    .update(customObjectRecords)
    .set({ name: input.name === undefined ? r.name : recordName.parse(input.name), values })
    .where(and(eq(customObjectRecords.subAccountId, subAccountId), eq(customObjectRecords.id, r.id)))
    .returning({ id: customObjectRecords.id })
    .catch(friendly(false));
  if (!rows.length) throw new UserFacingError(NOT_ALLOWED);
}

export async function deleteObjectRecord(tx: UserTx, subAccountId: string, recordId: string) {
  const rows = await tx
    .delete(customObjectRecords)
    .where(and(eq(customObjectRecords.subAccountId, subAccountId), eq(customObjectRecords.id, recordId)))
    .returning({ id: customObjectRecords.id })
    .catch(friendly(false));
  if (!rows.length) throw new UserFacingError("You don't have permission to delete these records.");
}

/** Links contacts to a record (already linked ones are skipped). Returns how many were added. */
export async function linkRecordContacts(tx: UserTx, scope: { agencyId: string; subAccountId: string }, recordId: string, contactIds: string[]) {
  const ids = z.array(z.uuid()).min(1, "Pick at least one contact").max(500).parse(contactIds);
  const [r] = await tx
    .select({ id: customObjectRecords.id })
    .from(customObjectRecords)
    .where(and(eq(customObjectRecords.subAccountId, scope.subAccountId), eq(customObjectRecords.id, recordId)));
  if (!r) throw new UserFacingError("No record with that id in this account.");
  const visible = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, scope.subAccountId), inArray(contacts.id, ids)));
  if (!visible.length) throw new UserFacingError("Those contacts weren't found in this account.");
  const rows = await tx
    .insert(customObjectRecordContacts)
    .values(visible.map((c) => ({ ...scope, recordId: r.id, contactId: c.id })))
    .onConflictDoNothing()
    .returning({ id: customObjectRecordContacts.contactId })
    .catch(friendly(false));
  return rows.length;
}

export async function unlinkRecordContact(tx: UserTx, subAccountId: string, recordId: string, contactId: string) {
  const rows = await tx
    .delete(customObjectRecordContacts)
    .where(
      and(
        eq(customObjectRecordContacts.subAccountId, subAccountId),
        eq(customObjectRecordContacts.recordId, recordId),
        eq(customObjectRecordContacts.contactId, contactId),
      ),
    )
    .returning({ id: customObjectRecordContacts.contactId })
    .catch(friendly(false));
  if (!rows.length) throw new UserFacingError(NOT_ALLOWED);
}

/** A contact's linked records, with their object, for the contact page. */
export async function contactObjectRecords(tx: UserTx, subAccountId: string, contactId: string) {
  return tx
    .select({
      id: customObjectRecords.id,
      name: customObjectRecords.name,
      objectId: customObjects.id,
      objectName: customObjects.name,
      pluralName: customObjects.pluralName,
    })
    .from(customObjectRecordContacts)
    .innerJoin(customObjectRecords, eq(customObjectRecords.id, customObjectRecordContacts.recordId))
    .innerJoin(customObjects, eq(customObjects.id, customObjectRecords.objectId))
    .where(and(eq(customObjectRecordContacts.subAccountId, subAccountId), eq(customObjectRecordContacts.contactId, contactId)))
    .orderBy(asc(sql`lower(${customObjects.pluralName})`), asc(sql`lower(${customObjectRecords.name})`))
    .limit(200);
}

/** Records a contact can be linked to (not linked yet), across the account's objects, by object then name (up to 500). */
export async function objectRecordChoices(tx: UserTx, subAccountId: string, contactId: string) {
  return tx
    .select({ id: customObjectRecords.id, name: customObjectRecords.name, pluralName: customObjects.pluralName })
    .from(customObjectRecords)
    .innerJoin(customObjects, eq(customObjects.id, customObjectRecords.objectId))
    .where(
      and(
        eq(customObjectRecords.subAccountId, subAccountId),
        sql`not exists (select 1 from ${customObjectRecordContacts} l where l.record_id = ${customObjectRecords.id} and l.contact_id = ${contactId})`,
      ),
    )
    .orderBy(asc(sql`lower(${customObjects.pluralName})`), asc(sql`lower(${customObjectRecords.name})`))
    .limit(500);
}

/** Contacts a record can be linked to (not linked yet), by name (up to 500). */
export async function recordContactChoices(tx: UserTx, subAccountId: string, recordId: string) {
  const rows = await tx
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone })
    .from(contacts)
    .where(
      and(
        eq(contacts.subAccountId, subAccountId),
        sql`not exists (select 1 from ${customObjectRecordContacts} l where l.contact_id = ${contacts.id} and l.record_id = ${recordId})`,
      ),
    )
    .orderBy(asc(contacts.firstName), asc(contacts.lastName))
    .limit(500);
  return rows.map((r) => ({ id: r.id, name: contactDisplayName(r), detail: r.email ?? r.phone ?? "" }));
}

/** What a record can be linked to besides contacts (GoHighLevel's associations). */
export type RecordLinkKind = "deal" | "company";

const linkIds = (what: string) => z.array(z.uuid()).min(1, `Pick at least one ${what}`).max(500);

async function requireRecord(tx: UserTx, subAccountId: string, recordId: string) {
  const [r] = uuidRe.test(recordId)
    ? await tx
        .select({ id: customObjectRecords.id })
        .from(customObjectRecords)
        .where(and(eq(customObjectRecords.subAccountId, subAccountId), eq(customObjectRecords.id, recordId)))
    : [];
  if (!r) throw new UserFacingError("No record with that id in this account.");
  return r;
}

/**
 * Links deals or companies to a record (already linked ones are skipped; ones the person can't see are left out).
 * Returns how many were added.
 */
export async function linkRecordTo(tx: UserTx, scope: { agencyId: string; subAccountId: string }, recordId: string, kind: RecordLinkKind, ids: string[]) {
  const picked = linkIds(kind).parse(ids);
  const r = await requireRecord(tx, scope.subAccountId, recordId);
  if (kind === "deal") {
    const visible = await tx
      .select({ id: opportunities.id })
      .from(opportunities)
      .where(and(eq(opportunities.subAccountId, scope.subAccountId), inArray(opportunities.id, picked)));
    if (!visible.length) throw new UserFacingError("Those deals weren't found in this account.");
    const rows = await tx
      .insert(customObjectRecordDeals)
      .values(visible.map((d) => ({ ...scope, recordId: r.id, opportunityId: d.id })))
      .onConflictDoNothing()
      .returning({ id: customObjectRecordDeals.opportunityId })
      .catch(friendly(false));
    return rows.length;
  }
  const visible = await tx
    .select({ id: companies.id })
    .from(companies)
    .where(and(eq(companies.subAccountId, scope.subAccountId), inArray(companies.id, picked)));
  if (!visible.length) throw new UserFacingError("Those companies weren't found in this account.");
  const rows = await tx
    .insert(customObjectRecordCompanies)
    .values(visible.map((c) => ({ ...scope, recordId: r.id, companyId: c.id })))
    .onConflictDoNothing()
    .returning({ id: customObjectRecordCompanies.companyId })
    .catch(friendly(false));
  return rows.length;
}

export async function unlinkRecordFrom(tx: UserTx, subAccountId: string, recordId: string, kind: RecordLinkKind, id: string) {
  const rows =
    kind === "deal"
      ? await tx
          .delete(customObjectRecordDeals)
          .where(and(eq(customObjectRecordDeals.subAccountId, subAccountId), eq(customObjectRecordDeals.recordId, recordId), eq(customObjectRecordDeals.opportunityId, id)))
          .returning({ id: customObjectRecordDeals.opportunityId })
          .catch(friendly(false))
      : await tx
          .delete(customObjectRecordCompanies)
          .where(and(eq(customObjectRecordCompanies.subAccountId, subAccountId), eq(customObjectRecordCompanies.recordId, recordId), eq(customObjectRecordCompanies.companyId, id)))
          .returning({ id: customObjectRecordCompanies.companyId })
          .catch(friendly(false));
  if (!rows.length) throw new UserFacingError(NOT_ALLOWED);
}

/** The records linked to a deal or company, with their object (for the deal and company pages). */
export async function linkedObjectRecords(tx: UserTx, subAccountId: string, kind: RecordLinkKind, id: string) {
  if (!uuidRe.test(id)) return [];
  const link =
    kind === "deal"
      ? sql`exists (select 1 from ${customObjectRecordDeals} l where l.record_id = ${customObjectRecords.id} and l.opportunity_id = ${id})`
      : sql`exists (select 1 from ${customObjectRecordCompanies} l where l.record_id = ${customObjectRecords.id} and l.company_id = ${id})`;
  return tx
    .select({
      id: customObjectRecords.id,
      name: customObjectRecords.name,
      objectId: customObjects.id,
      objectName: customObjects.name,
      pluralName: customObjects.pluralName,
    })
    .from(customObjectRecords)
    .innerJoin(customObjects, eq(customObjects.id, customObjectRecords.objectId))
    .where(and(eq(customObjectRecords.subAccountId, subAccountId), link))
    .orderBy(asc(sql`lower(${customObjects.pluralName})`), asc(sql`lower(${customObjectRecords.name})`))
    .limit(200);
}

/** Records a deal or company can be linked to (not linked yet), by object then name (up to 500). */
export async function linkableObjectRecords(tx: UserTx, subAccountId: string, kind: RecordLinkKind, id: string) {
  if (!uuidRe.test(id)) return [];
  const linked =
    kind === "deal"
      ? sql`not exists (select 1 from ${customObjectRecordDeals} l where l.record_id = ${customObjectRecords.id} and l.opportunity_id = ${id})`
      : sql`not exists (select 1 from ${customObjectRecordCompanies} l where l.record_id = ${customObjectRecords.id} and l.company_id = ${id})`;
  return tx
    .select({ id: customObjectRecords.id, name: customObjectRecords.name, pluralName: customObjects.pluralName })
    .from(customObjectRecords)
    .innerJoin(customObjects, eq(customObjects.id, customObjectRecords.objectId))
    .where(and(eq(customObjectRecords.subAccountId, subAccountId), linked))
    .orderBy(asc(sql`lower(${customObjects.pluralName})`), asc(sql`lower(${customObjectRecords.name})`))
    .limit(500);
}

/** Deals or companies a record can be linked to (not linked yet), newest deals first / companies by name (up to 500). */
export async function recordLinkChoices(tx: UserTx, subAccountId: string, recordId: string, kind: RecordLinkKind) {
  if (!uuidRe.test(recordId)) return [];
  if (kind === "deal") {
    const rows = await tx
      .select({ id: opportunities.id, title: opportunities.title, value: opportunities.value, currency: opportunities.currency, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone })
      .from(opportunities)
      .innerJoin(contacts, eq(contacts.id, opportunities.contactId))
      .where(
        and(
          eq(opportunities.subAccountId, subAccountId),
          sql`not exists (select 1 from ${customObjectRecordDeals} l where l.opportunity_id = ${opportunities.id} and l.record_id = ${recordId})`,
        ),
      )
      .orderBy(desc(opportunities.createdAt))
      .limit(500);
    return rows.map((r) => ({ id: r.id, name: r.title, detail: contactDisplayName(r) }));
  }
  const rows = await tx
    .select({ id: companies.id, name: companies.name })
    .from(companies)
    .where(
      and(
        eq(companies.subAccountId, subAccountId),
        sql`not exists (select 1 from ${customObjectRecordCompanies} l where l.company_id = ${companies.id} and l.record_id = ${recordId})`,
      ),
    )
    .orderBy(asc(sql`lower(${companies.name})`))
    .limit(500);
  return rows.map((r) => ({ id: r.id, name: r.name, detail: "" }));
}

// ---------------------------------------------------------------------------------------------------------------------
// CSV import

export const OBJECT_IMPORT_MAX_ROWS = 1000;
/** One CSV row: column name → cell. */
export type ObjectImportRow = Record<string, string>;
export type ObjectImportResult = {
  added: number;
  /** Rows linked to a contact found by its email or phone. */
  linked: number;
  /** Rows that weren't added, by their line in the file (the header is line 1). */
  failed: { line: number; error: string }[];
  /** Columns that match nothing on the object (left out). */
  ignored: string[];
};

const CONTACT_EMAIL = ["contact email", "email"];
const CONTACT_PHONE = ["contact phone", "phone", "mobile"];
const lastTen = (v: string) => v.replace(/\D/g, "").slice(-10);

/**
 * Adds records from CSV rows (as the signed-in person: "Add contacts" and, to link, "Edit contacts" apply). The name is
 * the column called like the object's name label (or "Name"); other columns match fields by label or key; a "Contact
 * email" / "Email" or "Contact phone" / "Phone" column links each record to the contact with that email or phone (the
 * last 10 digits). A row with a bad value is skipped with the reason; the rest are added.
 */
export async function importObjectRecords(tx: UserTx, scope: { agencyId: string; subAccountId: string }, objectId: string, rows: ObjectImportRow[]): Promise<ObjectImportResult> {
  const o = await requireObject(tx, scope.subAccountId, objectId);
  if (!rows.length) throw new UserFacingError("There are no rows in that file.");
  if (rows.length > OBJECT_IMPORT_MAX_ROWS) throw new UserFacingError(`Import up to ${OBJECT_IMPORT_MAX_ROWS} rows at a time.`);
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const norm = (h: string) => h.trim().toLowerCase();
  const nameCol = headers.find((h) => norm(h) === o.primaryLabel.trim().toLowerCase()) ?? headers.find((h) => norm(h) === "name");
  if (!nameCol) throw new UserFacingError(`The file needs a “${o.primaryLabel}” column.`);
  const defs = objectFieldDefs(o.fields);
  const fieldCols = new Map<string, string>();
  for (const h of headers) {
    if (h === nameCol) continue;
    const d = defs.find((x) => x.key === h.trim() || x.label.toLowerCase() === norm(h));
    if (d && ![...fieldCols.values()].includes(d.key)) fieldCols.set(h, d.key);
  }
  const emailCol = headers.find((h) => h !== nameCol && !fieldCols.has(h) && CONTACT_EMAIL.includes(norm(h)));
  const phoneCol = headers.find((h) => h !== nameCol && !fieldCols.has(h) && CONTACT_PHONE.includes(norm(h)));
  const ignored = headers.filter((h) => h !== nameCol && h !== emailCol && h !== phoneCol && !fieldCols.has(h) && h.trim() !== "");

  const failed: ObjectImportResult["failed"] = [];
  const valid: { line: number; name: string; values: Record<string, unknown>; email: string | null; phone: string | null }[] = [];
  rows.forEach((row, i) => {
    const line = i + 2;
    try {
      const raw: Record<string, string> = {};
      for (const [col, key] of fieldCols) if ((row[col] ?? "").trim() !== "") raw[key] = row[col]!;
      const nameValue = recordName.safeParse(row[nameCol] ?? "");
      if (!nameValue.success) throw new UserFacingError(`No ${o.primaryLabel.toLowerCase()}.`);
      valid.push({
        line,
        name: nameValue.data,
        values: objectRecordValues(o.fields, {}, raw),
        email: emailCol ? (row[emailCol] ?? "").trim().toLowerCase() || null : null,
        phone: phoneCol && lastTen(row[phoneCol] ?? "").length >= 6 ? lastTen(row[phoneCol]!) : null,
      });
    } catch (e) {
      failed.push({ line, error: e instanceof UserFacingError ? e.message : "This row couldn't be read." });
    }
  });
  if (!valid.length) return { added: 0, linked: 0, failed, ignored };

  // Contacts by email / last 10 digits of the phone, among the ones the person can see (the oldest when several match).
  const emails = [...new Set(valid.map((v) => v.email).filter((e): e is string => !!e))];
  const phones = [...new Set(valid.map((v) => v.phone).filter((p): p is string => !!p))];
  const byEmail = new Map<string, string>();
  const byPhone = new Map<string, string>();
  if (emails.length) {
    const found = await tx
      .select({ id: contacts.id, email: sql<string>`lower(${contacts.email})` })
      .from(contacts)
      .where(and(eq(contacts.subAccountId, scope.subAccountId), inArray(sql`lower(${contacts.email})`, emails)))
      .orderBy(asc(contacts.createdAt));
    for (const c of found) if (!byEmail.has(c.email)) byEmail.set(c.email, c.id);
  }
  if (phones.length) {
    const digits = sql`right(regexp_replace(coalesce(${contacts.phone}, ''), '\\D', '', 'g'), 10)`;
    const found = await tx
      .select({ id: contacts.id, phone: sql<string>`${digits}` })
      .from(contacts)
      .where(and(eq(contacts.subAccountId, scope.subAccountId), inArray(digits, phones)))
      .orderBy(asc(contacts.createdAt));
    for (const c of found) if (!byPhone.has(c.phone)) byPhone.set(c.phone, c.id);
  }

  const inserted = await tx
    .insert(customObjectRecords)
    .values(valid.map((v) => ({ ...scope, objectId: o.id, name: v.name, values: v.values })))
    .returning({ id: customObjectRecords.id })
    .catch(friendly(false));
  const links = inserted
    .map((r, i) => {
      const v = valid[i]!;
      const contactId = (v.email && byEmail.get(v.email)) || (v.phone && byPhone.get(v.phone)) || null;
      return contactId ? { ...scope, recordId: r.id, contactId } : null;
    })
    .filter((l): l is NonNullable<typeof l> => l !== null);
  if (links.length) await tx.insert(customObjectRecordContacts).values(links).onConflictDoNothing().catch(friendly(false));
  return { added: inserted.length, linked: links.length, failed, ignored };
}
