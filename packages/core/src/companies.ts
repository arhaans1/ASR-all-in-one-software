import { companies, contacts, opportunities, profiles, type UserTx } from "@asr/db";
import { and, asc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { contactDisplayName } from "./contacts";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { GST_STATES, isValidGstin } from "./gst";

/**
 * Companies (docs/CONTACTS.md "Companies"): the businesses contacts work at, like GoHighLevel's Companies. A contact
 * links to one company (contacts.company_id). The database keeps the contact's company name in step with it, and a
 * typed company name (the team, forms, imports) links the account's company of that name. Everyone with Contacts sees
 * the companies; adding, changing and deleting follow the contacts permissions.
 */

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

export const companyInput = z.object({
  name: z.string().trim().min(1, "Name the company").max(200),
  website: optional(300).refine((v) => !v || /^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(v), "Enter a website like example.com"),
  phone: optional(40),
  email: optional(200).refine((v) => !v || z.email().safeParse(v).success, "Enter a valid email"),
  address: optional(500),
  industry: optional(100),
  description: optional(5000),
  /** Billing details (docs/PAYMENTS.md "Client billing details"). */
  gstin: z
    .string()
    .nullish()
    .transform((v) => v?.replace(/\s/g, "").toUpperCase() || null)
    .refine((v) => !v || isValidGstin(v), "That GSTIN doesn't look right"),
  pan: z
    .string()
    .nullish()
    .transform((v) => v?.trim().toUpperCase() || null)
    .refine((v) => !v || /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v), "A PAN looks like ABCDE1234F"),
  stateCode: z
    .string()
    .nullish()
    .transform((v) => v?.trim() || null)
    .refine((v) => !v || Boolean(GST_STATES[v]), "Pick a state"),
}).transform((d) => ({
  ...d,
  // A GSTIN carries the state (its first two digits) and the PAN.
  stateCode: d.gstin ? d.gstin.slice(0, 2) : d.stateCode,
  pan: d.pan ?? (d.gstin ? d.gstin.slice(2, 12) : null),
}));
export type CompanyInput = z.input<typeof companyInput>;

const NOT_ALLOWED = "You don't have permission to change companies in this account.";

function friendly(error: unknown): never {
  if (isUniqueViolation(error)) throw new UserFacingError("There's already a company with that name in this account.");
  if (isPermissionDenied(error)) throw new UserFacingError(NOT_ALLOWED);
  throw error;
}

/** The account's companies (name search), with how many contacts and open deals each has (that the person can see). */
export async function listCompanies(tx: UserTx, subAccountId: string, opts: { q?: string; limit?: number } = {}) {
  const q = opts.q?.trim();
  const where = [eq(companies.subAccountId, subAccountId)];
  if (q) where.push(or(ilike(companies.name, `%${q}%`), ilike(companies.website, `%${q}%`), ilike(companies.industry, `%${q}%`))!);
  return tx
    .select({
      id: companies.id,
      name: companies.name,
      website: companies.website,
      phone: companies.phone,
      industry: companies.industry,
      ownerUserId: companies.ownerUserId,
      ownerName: sql<string | null>`(select coalesce(nullif(p.full_name, ''), p.email) from ${profiles} p where p.id = companies.owner_user_id)`,
      contacts: sql<number>`(select count(*)::int from ${contacts} c where c.company_id = companies.id)`,
      openDeals: sql<number>`(select count(*)::int from ${opportunities} o join ${contacts} c on c.id = o.contact_id where c.company_id = companies.id and o.status = 'open')`,
      createdAt: companies.createdAt,
    })
    .from(companies)
    .where(and(...where))
    .orderBy(asc(sql`lower(${companies.name})`))
    .limit(Math.min(opts.limit ?? 500, 1000));
}

/** One company with its contacts and their deals (only those the person can see). */
export async function getCompany(tx: UserTx, subAccountId: string, companyId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(companyId)) return null;
  const [company] = await tx.select().from(companies).where(and(eq(companies.subAccountId, subAccountId), eq(companies.id, companyId)));
  if (!company) return null;
  const people = await tx
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone, tags: contacts.tags })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.companyId, companyId)))
    .orderBy(asc(contacts.firstName), asc(contacts.lastName))
    .limit(500);
  const deals = people.length
    ? await tx
        .select({ id: opportunities.id, title: opportunities.title, status: opportunities.status, value: opportunities.value, currency: opportunities.currency, contactId: opportunities.contactId, pipelineId: opportunities.pipelineId })
        .from(opportunities)
        .where(and(eq(opportunities.subAccountId, subAccountId), inArray(opportunities.contactId, people.map((p) => p.id))))
        .limit(500)
    : [];
  return { ...company, contacts: people.map((p) => ({ ...p, name: contactDisplayName(p) })), deals: deals.map((d) => ({ ...d, value: Number(d.value) })) };
}

/** Contacts that can be linked to a company: those with no company yet (by name, up to 500). */
export async function companyContactChoices(tx: UserTx, subAccountId: string) {
  const rows = await tx
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), isNull(contacts.companyId)))
    .orderBy(asc(contacts.firstName), asc(contacts.lastName))
    .limit(500);
  return rows.map((r) => ({ id: r.id, name: contactDisplayName(r), detail: r.email ?? r.phone ?? "" }));
}

/** Adds a company; contacts already carrying its name are linked to it. */
export async function createCompany(tx: UserTx, scope: { agencyId: string; subAccountId: string }, input: CompanyInput) {
  const data = companyInput.parse(input);
  const [row] = await tx
    .insert(companies)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...data })
    .returning({ id: companies.id })
    .catch(friendly);
  return row!.id;
}

/** Changes a company; a new name follows onto its contacts. */
export async function updateCompany(tx: UserTx, subAccountId: string, companyId: string, input: CompanyInput) {
  const data = companyInput.parse(input);
  const rows = await tx
    .update(companies)
    .set(data)
    .where(and(eq(companies.subAccountId, subAccountId), eq(companies.id, companyId)))
    .returning({ id: companies.id })
    .catch(friendly);
  if (!rows.length) throw new UserFacingError(NOT_ALLOWED);
}

/** Deletes a company. Its contacts stay, unlinked, with the company name still on them. */
export async function deleteCompany(tx: UserTx, subAccountId: string, companyId: string) {
  const rows = await tx
    .delete(companies)
    .where(and(eq(companies.subAccountId, subAccountId), eq(companies.id, companyId)))
    .returning({ id: companies.id })
    .catch(friendly);
  if (!rows.length) throw new UserFacingError("You don't have permission to delete companies in this account.");
}

/** Links contacts to a company (or with null, unlinks them). Only contacts the person can edit change. */
export async function setContactsCompany(tx: UserTx, subAccountId: string, contactIds: string[], companyId: string | null) {
  const ids = z.array(z.uuid()).min(1, "Pick at least one contact").max(500).parse(contactIds);
  if (companyId) {
    const [co] = await tx.select({ id: companies.id }).from(companies).where(and(eq(companies.subAccountId, subAccountId), eq(companies.id, companyId)));
    if (!co) throw new UserFacingError("No company with that id in this account.");
  }
  const rows = await tx
    .update(contacts)
    .set({ companyId })
    .where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, ids)))
    .returning({ id: contacts.id })
    .catch(friendly);
  return rows.length;
}

/**
 * Makes a company for each company name typed on contacts that has no company yet (spelled as on the first contact
 * that has it, preferring one with mixed capitals), and links those contacts (only contacts the person can see). Returns how many companies were made and contacts linked.
 */
export async function createCompaniesFromContacts(tx: UserTx, scope: { agencyId: string; subAccountId: string }) {
  const names = await tx.execute<{ name: string }>(sql`
    select (array_agg(btrim(c.company_name) order by
      -- A spelling with mixed capitals ("Smile Dental") wins over all-lowercase or all-caps; then the first contact's.
      btrim(c.company_name) in (lower(btrim(c.company_name)), upper(btrim(c.company_name))), c.created_at, c.id))[1] as name from ${contacts} c
    where c.sub_account_id = ${scope.subAccountId} and c.company_id is null and nullif(btrim(c.company_name), '') is not null
      and length(btrim(c.company_name)) <= 200
    group by lower(btrim(c.company_name))
    order by 1
    limit 1000`);
  if (!names.length) return { companies: 0, contacts: 0 };
  const made = await tx
    .insert(companies)
    .values(names.map((n) => ({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: n.name })))
    .onConflictDoNothing()
    .returning({ id: companies.id })
    .catch(friendly);
  const [linked] = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from ${contacts} c where c.company_id = any(${sql`array[${sql.join(made.map((m) => sql`${m.id}::uuid`), sql`, `)}]::uuid[]`})`);
  return { companies: made.length, contacts: made.length ? (linked?.n ?? 0) : 0 };
}
