import { agencies, billingDocuments, profiles, subAccounts, type DocumentClient, type DocumentLine, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { getContact } from "./contacts";
import { listCustomFields } from "./custom-fields";
import { buildMergeContext, listCustomValues, renderTemplate } from "./custom-values";

/**
 * Merge fields in documents (docs/DOCUMENTS.md "Merge fields"): {{contact.name}}, {{location.name}}, {{custom_values.*}}…
 * in the title, the subtitle, the text and the lines. A draft keeps them as typed (so it can become a template) and shows
 * them filled; they're filled for good when it goes to the client.
 */

const TAG = /\{\{[^{}]*\}\}/;

/** A filler for a contact, or for a document's client as typed when it has no contact (or the contact has no such detail). */
export async function documentFiller(tx: UserTx, o: { subAccountId: string; userId?: string | null; contactId?: string | null; client?: DocumentClient | null; now?: Date }) {
  const [account] = await tx
    .select({ name: subAccounts.name, agencyName: agencies.name, timezone: subAccounts.timezone, phone: subAccounts.businessPhone, address: subAccounts.businessAddress })
    .from(subAccounts)
    .innerJoin(agencies, eq(agencies.id, subAccounts.agencyId))
    .where(eq(subAccounts.id, o.subAccountId));
  const [me] = o.userId ? await tx.select({ fullName: profiles.fullName, email: profiles.email }).from(profiles).where(eq(profiles.id, o.userId)) : [];
  const contact = o.contactId ? await getContact(tx, o.subAccountId, o.contactId) : null;
  const ctx = buildMergeContext({
    contact,
    contactFields: contact ? await listCustomFields(tx, o.subAccountId) : [],
    values: await listCustomValues(tx, o.subAccountId),
    locationName: account?.name,
    locationPhone: account?.phone,
    locationAddress: account?.address,
    agencyName: account?.agencyName,
  });
  const client = o.client;
  if (client) {
    const c = (ctx.contact ?? {}) as Record<string, string | undefined>;
    // The name as it stands on this document wins, so the title and the client block agree.
    const name = client.name?.trim() || c.name || client.companyName?.trim() || "";
    ctx.contact = {
      ...c,
      name,
      first_name: c.first_name || name.split(/\s+/)[0],
      email: c.email || client.email || "",
      phone: c.phone || client.phone || "",
      company_name: client.companyName?.trim() || c.company_name || "",
    };
  }
  const fullName = me?.fullName?.trim() || "";
  ctx.user = { name: fullName, first_name: fullName.split(/\s+/)[0] ?? "", email: me?.email ?? "" };
  ctx.timeZone = account?.timezone;
  if (o.now) ctx.now = o.now;
  // Among other words, a value stays on its line (an address in a heading or a details row).
  const oneLine = (v: string) => v.trim().replace(/[ \t]*,?[ \t]*\r?\n\s*/g, ", ");
  const fill = (text: string) =>
    text.includes("{{")
      ? text
          .split("\n")
          .map((line) => (!TAG.test(line) ? line : /^\s*\{\{[^{}]*\}\}\s*$/.test(line) ? renderTemplate(line, ctx) : renderTemplate(line, ctx, oneLine)))
          .join("\n")
      : text;
  /** A short line that makes no sense with a gap in it ("for {{contact.name}}"): left out when a field in it is empty. */
  const fillWhole = (text: string) => ((text.match(new RegExp(TAG, "g")) ?? []).every((t) => renderTemplate(t, ctx).trim()) ? fill(text) : null);
  return Object.assign(fill, { whole: fillWhole });
}

type Filled = Pick<typeof billingDocuments.$inferSelect, "title" | "subtitle" | "body" | "notes" | "terms"> & { lines: DocumentLine[] };
type Source = Filled & Pick<typeof billingDocuments.$inferSelect, "subAccountId" | "contactId" | "client" | "createdBy">;

/** What a document's texts say once its merge fields are filled; null when it has none. */
export async function filledDocument(tx: UserTx, d: Source): Promise<Filled | null> {
  const has = (v: string | null | undefined) => Boolean(v && TAG.test(v));
  if (![d.title, d.subtitle, d.body, d.notes, d.terms].some(has) && !d.lines.some((l) => has(l.name) || has(l.description))) return null;
  const fill = await documentFiller(tx, { subAccountId: d.subAccountId, userId: d.createdBy, contactId: d.contactId, client: d.client });
  const text = (v: string | null) => (v ? fill(v).trim() || null : v);
  return {
    title: text(d.title),
    subtitle: d.subtitle ? fill.whole(d.subtitle) : null,
    body: text(d.body),
    notes: text(d.notes),
    terms: text(d.terms),
    lines: d.lines.map((l) => ({ ...l, name: fill(l.name).trim() || l.name, ...(l.description ? { description: fill(l.description).trim() || null } : {}) })),
  };
}
