import { contactNotes, contacts, profiles, type UserTx } from "@asr/db";
import { and, count, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { isUniqueViolation, UserFacingError } from "./errors";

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
    phone: optionalText(30),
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

export async function listContacts(
  tx: UserTx,
  subAccountId: string,
  opts: { q?: string; limit?: number; offset?: number } = {},
) {
  const limit = Math.min(opts.limit ?? 50, 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const filters: SQL[] = [eq(contacts.subAccountId, subAccountId)];
  const q = opts.q?.trim();
  if (q) {
    const tsq = toPrefixQuery(q);
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    filters.push(
      sql`(${tsq ? sql`${contacts.search} @@ to_tsquery('simple', ${tsq}) or ` : sql``}${contacts.email} ilike ${like} or ${contacts.phone} ilike ${like})`,
    );
  }
  const where = and(...filters);
  const rows = await tx.select().from(contacts).where(where).orderBy(desc(contacts.createdAt)).limit(limit).offset(offset);
  const [total] = await tx.select({ n: count() }).from(contacts).where(where);
  return { rows, total: total?.n ?? 0, limit, offset };
}

export async function getContact(tx: UserTx, subAccountId: string, contactId: string) {
  const [row] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)));
  return row ?? null;
}

export async function createContact(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: ContactInput,
) {
  const data = contactInput.parse(input);
  try {
    const [row] = await tx
      .insert(contacts)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ownerUserId: scope.userId, ...data })
      .returning();
    return row!;
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserFacingError("A contact with this email already exists.");
    throw error;
  }
}

export async function updateContact(tx: UserTx, subAccountId: string, contactId: string, input: ContactInput) {
  const data = contactInput.parse(input);
  try {
    const [row] = await tx
      .update(contacts)
      .set(data)
      .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)))
      .returning();
    return row ?? null;
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserFacingError("A contact with this email already exists.");
    throw error;
  }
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
