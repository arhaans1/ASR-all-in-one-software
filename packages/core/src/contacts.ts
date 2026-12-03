import { contactNotes, contacts, profiles, type UserTx } from "@asr/db";
import { and, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { isUniqueViolation, UserFacingError } from "./errors";
import { assertWithinLimit } from "./plans";
import { normalizeStoredPhone } from "./phone";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullish();

export const contactInput = z
  .object({
    firstName: optionalText(100),
    lastName: optionalText(100),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .transform((v) => (v === "" ? null : v))
      .pipe(z.email("Enter a valid email").nullable())
      .nullish(),
    // Saved as +<country code><number> when it's a valid Indian mobile typed without the code.
    phone: optionalText(30).transform((v) => (v ? (normalizeStoredPhone(v) ?? v) : v)),
    companyName: optionalText(200),
    source: optionalText(100),
    tags: z.array(z.string().trim().min(1).max(50)).max(50).default([]),
  })
  .refine((c) => c.firstName || c.lastName || c.email || c.phone, {
    message: "Add at least a name, email or phone",
  });

export type ContactInput = z.input<typeof contactInput>;

/** Turns free text into a prefix full-text query: "asha pat" → asha:* & pat:* */
export function toPrefixQuery(q: string): string | null {
  const words = q.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) return null;
  return words.slice(0, 8).map((w) => `${w.toLowerCase()}:*`).join(" & ");
}

export type ContactFilter = { q?: string; tag?: string };

function contactWhere(subAccountId: string, opts: ContactFilter): SQL {
  const filters: SQL[] = [eq(contacts.subAccountId, subAccountId)];
  const q = opts.q?.trim();
  if (q) {
    const tsq = toPrefixQuery(q);
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    filters.push(
      sql`(${tsq ? sql`${contacts.search} @@ to_tsquery('simple', ${tsq}) or ` : sql``}${contacts.email} ilike ${like} or ${contacts.phone} ilike ${like})`,
    );
  }
  const tag = opts.tag?.trim();
  if (tag) filters.push(sql`${contacts.tags} @> array[${tag}]::text[]`);
  return and(...filters)!;
}

export async function listContacts(
  tx: UserTx,
  subAccountId: string,
  opts: ContactFilter & { limit?: number; offset?: number } = {},
) {
  const limit = Math.min(opts.limit ?? 50, 500);
  const offset = Math.max(opts.offset ?? 0, 0);
  const where = contactWhere(subAccountId, opts);
  const rows = await tx.select().from(contacts).where(where).orderBy(desc(contacts.createdAt)).limit(limit).offset(offset);
  const [total] = await tx.select({ n: count() }).from(contacts).where(where);
  return { rows, total: total?.n ?? 0, limit, offset };
}

/** Every tag used in the sub-account, with how many contacts have it. */
export async function listTags(tx: UserTx, subAccountId: string): Promise<{ tag: string; count: number }[]> {
  const rows = await tx.execute<{ tag: string; count: number }>(sql`
    select t.tag, count(*)::int as count
    from ${contacts} c, unnest(c.tags) as t(tag)
    where c.sub_account_id = ${subAccountId}
    group by t.tag
    order by lower(t.tag)`);
  return [...rows];
}

export async function getContact(tx: UserTx, subAccountId: string, contactId: string) {
  const [row] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)));
  return row ?? null;
}

/** A Postgres text[] built from a JS list (the sql template would otherwise spread it into separate values). */
export function textArray(items: string[]): SQL {
  return items.length ? sql`array[${sql.join(items.map((i) => sql`${i}`), sql`, `)}]::text[]` : sql`'{}'::text[]`;
}

export type CustomFieldChanges = { set: Record<string, unknown>; clear: string[] };

const mergeCustom = (changes?: CustomFieldChanges) =>
  changes
    ? sql`(${contacts.customFields} - ${textArray(changes.clear)}) || ${JSON.stringify(changes.set)}::jsonb`
    : undefined;

export async function createContact(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: ContactInput,
  custom?: CustomFieldChanges,
) {
  const data = contactInput.parse(input);
  await assertWithinLimit(tx, scope.agencyId, "contacts");
  try {
    const [row] = await tx
      .insert(contacts)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        ownerUserId: scope.userId,
        ...data,
        customFields: custom?.set ?? {},
      })
      .returning();
    return row!;
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserFacingError("A contact with this email already exists.");
    throw error;
  }
}

export async function updateContact(
  tx: UserTx,
  subAccountId: string,
  contactId: string,
  input: ContactInput,
  custom?: CustomFieldChanges,
) {
  const data = contactInput.parse(input);
  try {
    const [row] = await tx
      .update(contacts)
      .set({ ...data, ...(custom ? { customFields: mergeCustom(custom) } : {}) })
      .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)))
      .returning();
    return row ?? null;
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserFacingError("A contact with this email already exists.");
    throw error;
  }
}

/** Changes only custom fields (a contact page section); standard fields stay as they are. */
export async function updateContactCustomFields(tx: UserTx, subAccountId: string, contactId: string, custom: CustomFieldChanges) {
  const rows = await tx
    .update(contacts)
    .set({ customFields: mergeCustom(custom) })
    .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)))
    .returning({ id: contacts.id });
  return rows.length > 0;
}

export async function deleteContact(tx: UserTx, subAccountId: string, contactId: string) {
  const rows = await tx
    .delete(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)))
    .returning({ id: contacts.id });
  return rows.length > 0;
}

export const noteInput = z.object({ body: z.string().trim().min(1, "Note is empty").max(10_000) });

export async function addNote(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  contactId: string,
  input: z.input<typeof noteInput>,
) {
  const { body } = noteInput.parse(input);
  const [row] = await tx
    .insert(contactNotes)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, contactId, body, authorUserId: scope.userId })
    .returning();
  return row!;
}

export async function listNotes(tx: UserTx, subAccountId: string, contactId: string) {
  return tx
    .select({
      id: contactNotes.id,
      body: contactNotes.body,
      createdAt: contactNotes.createdAt,
      authorName: profiles.fullName,
      authorEmail: profiles.email,
    })
    .from(contactNotes)
    .leftJoin(profiles, eq(profiles.id, contactNotes.authorUserId))
    .where(and(eq(contactNotes.subAccountId, subAccountId), eq(contactNotes.contactId, contactId)))
    .orderBy(desc(contactNotes.createdAt));
}

export function contactDisplayName(c: {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
}): string {
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ");
  return name || c.email || c.phone || "Unnamed contact";
}

// ── Bulk actions ────────────────────────────────────────────────────────────────────

const bulkIds = z.array(z.uuid()).min(1, "Select at least one contact").max(500, "Select up to 500 contacts at a time");
const tagName = z.string().trim().min(1, "Enter a tag").max(50, "Tags can be up to 50 characters");

export async function bulkAddTag(tx: UserTx, subAccountId: string, ids: string[], tag: string): Promise<number> {
  const list = bulkIds.parse(ids);
  const t = tagName.parse(tag);
  const rows = await tx
    .update(contacts)
    .set({ tags: sql`array_append(${contacts.tags}, ${t}::text)` })
    .where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, list), sql`not (${contacts.tags} @> array[${t}]::text[])`))
    .returning({ id: contacts.id });
  return rows.length;
}

export async function bulkRemoveTag(tx: UserTx, subAccountId: string, ids: string[], tag: string): Promise<number> {
  const list = bulkIds.parse(ids);
  const t = tagName.parse(tag);
  const rows = await tx
    .update(contacts)
    .set({ tags: sql`array_remove(${contacts.tags}, ${t}::text)` })
    .where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, list), sql`${contacts.tags} @> array[${t}]::text[]`))
    .returning({ id: contacts.id });
  return rows.length;
}

export async function bulkDeleteContacts(tx: UserTx, subAccountId: string, ids: string[]): Promise<number> {
  const list = bulkIds.parse(ids);
  const rows = await tx
    .delete(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, list)))
    .returning({ id: contacts.id });
  return rows.length;
}

// ── Export ──────────────────────────────────────────────────────────────────────────

export const EXPORT_LIMIT = 50_000;

/** All contacts matching the filter (up to EXPORT_LIMIT), oldest first, for CSV export. */
export async function exportContacts(tx: UserTx, subAccountId: string, filter: ContactFilter = {}) {
  return tx
    .select()
    .from(contacts)
    .where(contactWhere(subAccountId, filter))
    .orderBy(contacts.createdAt)
    .limit(EXPORT_LIMIT);
}

/**
 * Builds CSV text (RFC 4180). Cells that a spreadsheet would treat as a formula
 * (starting with = + - @ or a tab) are prefixed with ' so opening the file is safe.
 */
export function toCsv(rows: (string | number | boolean | null | undefined)[][]): string {
  const cell = (v: string | number | boolean | null | undefined) => {
    let s = v === null || v === undefined ? "" : String(v);
    // Phone numbers and plain numbers ("+91 98100 00001", "-12.5") contain no letters, so can't call functions.
    if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s().-]+$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

/**
 * One-off clean-up: contact numbers saved without a country code become +91… (or the given
 * country) when valid. Numbers that already have a +code, or don't parse, are left alone. Runs as
 * the user (RLS). `apply: false` only counts.
 */
export async function normalizeContactPhones(tx: UserTx, subAccountId: string, opts: { apply: boolean; country?: import("./phone").CountryCode }) {
  const rows = await tx
    .select({ id: contacts.id, phone: contacts.phone })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), sql`${contacts.phone} is not null and ${contacts.phone} not like '+%'`));
  const changes = rows.flatMap((r) => {
    const next = normalizeStoredPhone(r.phone, opts.country);
    return next ? [{ id: r.id, from: r.phone!, to: next }] : [];
  });
  if (opts.apply) for (const c of changes) await tx.update(contacts).set({ phone: c.to }).where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, c.id)));
  return { checked: rows.length, changed: changes.length, left: rows.length - changes.length, sample: changes.slice(0, 5) };
}
