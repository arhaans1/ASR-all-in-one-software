import { contactEmails, contacts, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";

/**
 * One number, one contact (docs/CONTACTS.md "One number, one contact"). The database keeps the rule
 * (app.contact_identity, migration 1542); this finds who has a number or email, for the forms and imports that people
 * use, and keeps a contact's other emails.
 */

export type ContactOwner = { kind: "phone" | "email"; value: string; contactId: string | null; name: string | null };

const textArray = (values: string[]) => sql`(select coalesce(array_agg(v), '{}') from jsonb_array_elements_text(${JSON.stringify(values)}::jsonb) v)`;

/** Who has these numbers and emails in the account, as typed. `contactId` and `name` are null when the person may not see that contact. */
export async function contactOwners(tx: UserTx, subAccountId: string, find: { phones?: (string | null | undefined)[]; emails?: (string | null | undefined)[] }): Promise<ContactOwner[]> {
  const clean = (list: (string | null | undefined)[] = []) => [...new Set(list.map((v) => v?.trim()).filter((v): v is string => !!v))];
  const phones = clean(find.phones);
  const emails = clean(find.emails);
  if (!phones.length && !emails.length) return [];
  const rows = await tx.execute<{ kind: "phone" | "email"; value: string; contact_id: string | null; name: string | null }>(
    sql`select * from app.contact_owners(${subAccountId}::uuid, ${textArray(phones)}, ${textArray(emails)})`,
  );
  return rows.map((r) => ({ kind: r.kind, value: r.value, contactId: r.contact_id, name: r.name }));
}

/** Each number as its digits with the country code (null: unreadable), read as the account's country: rows of a file with one number are one person. */
export async function phoneDigits(tx: UserTx, subAccountId: string, phones: (string | null | undefined)[]): Promise<Map<string, string | null>> {
  const list = [...new Set(phones.filter((p): p is string => !!p))];
  if (!list.length) return new Map();
  const rows = await tx.execute<{ v: string; d: string | null }>(
    sql`select v, app.phone_digits(app.phone_e164(v, (select s.timezone from public.sub_accounts s where s.id = ${subAccountId}))) as d from unnest(${textArray(list)}) v`,
  );
  return new Map(rows.map((r) => [r.v, r.d]));
}

/** Contacts by email, lower-cased: their own or one of their others. Only the ones the person may see. */
export async function contactIdsByEmail(tx: UserTx, subAccountId: string, emails: string[]): Promise<Map<string, string>> {
  const owners = await contactOwners(tx, subAccountId, { emails });
  return new Map(owners.flatMap((o) => (o.contactId ? [[o.value.toLowerCase(), o.contactId] as const] : [])));
}

/** The contact with this email, when the person may see it: their own email or one of their others. */
export async function contactWithEmail(tx: UserTx, subAccountId: string, email: string): Promise<{ id: string } | undefined> {
  const id = (await contactIdsByEmail(tx, subAccountId, [email])).get(email.trim().toLowerCase());
  return id ? { id } : undefined;
}

/** The number or email belongs to another contact: the form offers to open that contact or merge. */
export class DuplicateContactError extends UserFacingError {
  constructor(readonly owner: ContactOwner) {
    const what = owner.kind === "phone" ? "phone number" : "email";
    super(
      owner.contactId ? `${owner.name} already has this ${what}.` : `Someone in this account already has this ${what}. Ask an admin: you can't see that contact.`,
      owner.kind === "phone" ? "duplicate_phone" : "duplicate_email",
      owner.contactId ?? undefined,
    );
    this.name = "DuplicateContactError";
  }
}

/** Refuses a number or email that another contact has (`except`: the contact being changed). */
export async function assertContactFree(tx: UserTx, subAccountId: string, v: { phone?: string | null; email?: string | null }, except?: string) {
  const owners = (await contactOwners(tx, subAccountId, { phones: [v.phone], emails: [v.email] })).filter((o) => !except || o.contactId !== except);
  const taken = owners.find((o) => o.kind === "phone") ?? owners[0];
  if (taken) throw new DuplicateContactError(taken);
}

/** What a refused write means, when someone else took the number or email at the same moment. Null for any other error. */
export function duplicateContactMessage(error: unknown): string | null {
  const e = error as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } } | null;
  const at = e?.cause?.code ? e.cause : e;
  if (at?.code !== "23505") return null;
  if (at.constraint_name === "contacts_phone_digits_key") return "A contact with this phone number already exists.";
  if (["contacts_sub_account_email_key", "contact_emails_key"].includes(at.constraint_name ?? "")) return "A contact with this email already exists.";
  if (at.constraint_name === "contact_emails_primary") return "That's already this contact's email.";
  return null;
}

// ── A contact's other emails ────────────────────────────────────────────────────────

export type ContactEmail = { id: string; email: string; source: string; canSignIn: boolean };

export async function listContactEmails(tx: UserTx, subAccountId: string, contactId: string): Promise<ContactEmail[]> {
  return tx
    .select({ id: contactEmails.id, email: contactEmails.email, source: contactEmails.source, canSignIn: contactEmails.canSignIn })
    .from(contactEmails)
    .where(and(eq(contactEmails.subAccountId, subAccountId), eq(contactEmails.contactId, contactId)))
    .orderBy(asc(contactEmails.createdAt), asc(contactEmails.email));
}

const emailInput = z.string().trim().toLowerCase().max(320).pipe(z.email("Enter a valid email"));
export const MAX_CONTACT_EMAILS = 20;

/** Adds another email to a contact. It also signs in to the member portal; messages still go to the primary one. */
export async function addContactEmail(tx: UserTx, scope: { agencyId: string; subAccountId: string }, contactId: string, email: string, source: "team" | "import" = "team") {
  const value = emailInput.parse(email);
  const mine = await listContactEmails(tx, scope.subAccountId, contactId);
  if (mine.some((m) => m.email === value)) return;
  if (mine.length >= MAX_CONTACT_EMAILS) throw new UserFacingError(`A contact can have up to ${MAX_CONTACT_EMAILS} other emails.`);
  const [owner] = await contactOwners(tx, scope.subAccountId, { emails: [value] });
  if (owner?.contactId === contactId) throw new UserFacingError("That's already this contact's email.");
  if (owner) throw new DuplicateContactError(owner);
  await tx.insert(contactEmails).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, contactId, email: value, source });
}

const oneEmail = (subAccountId: string, contactId: string, id: string) => and(eq(contactEmails.subAccountId, subAccountId), eq(contactEmails.contactId, contactId), eq(contactEmails.id, z.uuid().parse(id)));

export async function removeContactEmail(tx: UserTx, subAccountId: string, contactId: string, id: string) {
  await tx.delete(contactEmails).where(oneEmail(subAccountId, contactId, id));
}

/** Whether this email may sign in to the member portal (off for one typed on a public page onto someone who already has access). */
export async function setContactEmailSignIn(tx: UserTx, subAccountId: string, contactId: string, id: string, canSignIn: boolean) {
  await tx.update(contactEmails).set({ canSignIn }).where(oneEmail(subAccountId, contactId, id));
}

/** Makes one of their other emails the primary one; the old primary stays as another email (app.contact_email_swap). */
export async function makeContactEmailPrimary(tx: UserTx, subAccountId: string, contactId: string, id: string) {
  const [row] = await tx.select({ email: contactEmails.email }).from(contactEmails).where(oneEmail(subAccountId, contactId, id));
  if (!row) throw new UserFacingError("That email is no longer on this contact.");
  await tx.update(contacts).set({ email: row.email }).where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)));
}

/**
 * Of these contacts, the one a merge should keep first: who the person signs in as, else who bought, else who has more
 * courses, else the oldest (app.merge_order).
 */
export async function contactMergeOrder(tx: UserTx, ids: string[]): Promise<string[]> {
  const rows = await tx.execute<{ id: string }>(sql`select id from app.merge_order(${textArray(z.array(z.uuid()).max(50).parse(ids))}::uuid[]) with ordinality o(id, n) order by n`);
  return rows.map((r) => r.id);
}
