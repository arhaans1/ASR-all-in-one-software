import { contactMerges, contacts, type UserTx } from "@asr/db";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { contactDisplayName } from "./contacts";
import { UserFacingError } from "./errors";

/**
 * Duplicate contacts (docs/CONTACTS.md): people who came in twice, usually once by phone (WhatsApp, a call) and once
 * by email (a form). Emails are unique per account, so duplicates share a phone number or a full name.
 */

export type DuplicateContact = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  source: string | null;
  tags: string[];
  createdAt: Date;
};
export type DuplicateGroup = { reason: "phone" | "name"; key: string; contacts: DuplicateContact[] };

export const MAX_DUPLICATE_GROUPS = 100;

/**
 * Groups of possible duplicates: the same phone number (last 10 digits, so +91 98100 00001 and 9810000001 match),
 * then the same full name. A name group already covered by a phone group isn't repeated. Oldest contact first.
 */
export async function findDuplicateGroups(tx: UserTx, subAccountId: string): Promise<DuplicateGroup[]> {
  const rows = await tx.execute<{ reason: "phone" | "name"; key: string; ids: string[] }>(sql`
    with c as (
      select id, created_at,
        right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) as p,
        lower(regexp_replace(btrim(concat_ws(' ', first_name, last_name)), '\\s+', ' ', 'g')) as n
      from public.contacts where sub_account_id = ${subAccountId} and wa_group_jid is null
    )
    (select 'phone' as reason, p as key, array_agg(id order by created_at, id) as ids from c where length(p) = 10 group by p having count(*) > 1)
    union all
    (select 'name', n, array_agg(id order by created_at, id) from c where length(n) >= 3 group by n having count(*) > 1)
    limit ${MAX_DUPLICATE_GROUPS * 2}`);
  const groups: { reason: "phone" | "name"; key: string; ids: string[] }[] = [];
  for (const r of rows.filter((x) => x.reason === "phone")) groups.push(r);
  for (const r of rows.filter((x) => x.reason === "name")) {
    // Skip a name group whose contacts are all in one phone group already listed.
    if (!groups.some((g) => g.reason === "phone" && r.ids.every((id) => g.ids.includes(id)))) groups.push(r);
  }
  const picked = groups.slice(0, MAX_DUPLICATE_GROUPS);
  const allIds = [...new Set(picked.flatMap((g) => g.ids))];
  if (!allIds.length) return [];
  const details = await tx
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      phone: contacts.phone,
      source: contacts.source,
      tags: contacts.tags,
      createdAt: contacts.createdAt,
    })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, allIds)));
  const byId = new Map(details.map((d) => [d.id, { id: d.id, name: contactDisplayName(d), email: d.email, phone: d.phone, source: d.source, tags: d.tags, createdAt: d.createdAt }]));
  return picked
    .map((g) => ({ reason: g.reason, key: g.key, contacts: g.ids.map((id) => byId.get(id)).filter((c): c is DuplicateContact => Boolean(c)) }))
    .filter((g) => g.contacts.length > 1);
}

/** The contact a merged one became, for old links to it. Null when it wasn't merged, or the person can't see the kept one (RLS). */
export async function keptContact(tx: UserTx, subAccountId: string, contactId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: contactMerges.keptContactId })
    .from(contactMerges)
    .where(and(eq(contactMerges.subAccountId, subAccountId), eq(contactMerges.mergedId, contactId), isNull(contactMerges.undoneAt)));
  return row?.id ?? null;
}

/** The member a portal session or sign-in link is for now: the contact theirs was merged into, else themselves (withService, after the signature was checked). */
export async function mergedInto(tx: UserTx, contactId: string): Promise<string> {
  const [row] = await tx.execute<{ id: string }>(sql`select app.merged_into(${contactId}::uuid) as id`);
  return row!.id;
}

const mergeInput = z.object({
  keep: z.uuid(),
  merge: z.array(z.uuid()).min(1, "Pick at least two contacts").max(10, "Merge up to 10 contacts at a time"),
});

/**
 * Merges contacts into the one to keep (app.merge_contacts): their notes, deals, bookings, orders, messages,
 * automation runs, courses and the rest move over, blank details are filled in, tags combined, and the others are
 * removed. Needs "Edit contacts" and "Delete contacts". Returns how many were merged.
 */
export async function mergeContacts(tx: UserTx, keepId: string, mergeIds: string[]): Promise<number> {
  const { keep, merge } = mergeInput.parse({ keep: keepId, merge: [...new Set(mergeIds)].filter((id) => id !== keepId) });
  // A WhatsApp group is one group, not a person: it isn't merged with anyone.
  const groups = await tx.select({ id: contacts.id }).from(contacts).where(and(inArray(contacts.id, [keep, ...merge]), isNotNull(contacts.waGroupJid)));
  if (groups.length) throw new UserFacingError("WhatsApp groups can't be merged with other contacts.");
  try {
    for (const id of merge) await tx.execute(sql`select app.merge_contacts(${keep}::uuid, ${id}::uuid)`);
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "42501") throw new UserFacingError("You need \"Edit contacts\" and \"Delete contacts\" to merge contacts, and both must be in this account.");
    if (code === "22023") throw new UserFacingError("Pick two different contacts.");
    throw error;
  }
  return merge.length;
}
