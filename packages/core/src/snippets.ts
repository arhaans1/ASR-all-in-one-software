import { agencies, messageSnippets, profiles, subAccounts, type UserTx } from "@asr/db";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getContact } from "./contacts";
import { listCustomFields } from "./custom-fields";
import { buildMergeContext, listCustomValues, renderTemplate } from "./custom-values";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * Snippets (docs/CONVERSATIONS.md "Snippets"): saved replies shared by the account's team, inserted into a
 * conversation with merge fields filled for its contact. Row-level security: conversations.view reads them,
 * conversations.send writes them.
 */

export const snippetInput = z.object({
  name: z.string().trim().min(1, "Give the snippet a name").max(80),
  subject: z.string().trim().max(200).optional().default(""),
  body: z.string().trim().min(1, "Write the reply").max(5000),
});
export type SnippetInput = z.input<typeof snippetInput>;
export type Snippet = { id: string; name: string; subject: string; body: string; updatedAt: Date };

const NOT_ALLOWED = "Only people who can send messages can change snippets.";

export async function listSnippets(tx: UserTx, subAccountId: string): Promise<Snippet[]> {
  return tx
    .select({ id: messageSnippets.id, name: messageSnippets.name, subject: messageSnippets.subject, body: messageSnippets.body, updatedAt: messageSnippets.updatedAt })
    .from(messageSnippets)
    .where(eq(messageSnippets.subAccountId, subAccountId))
    .orderBy(asc(messageSnippets.name))
    .limit(500);
}

export async function createSnippet(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: SnippetInput): Promise<string> {
  const data = snippetInput.parse(input);
  try {
    const [row] = await tx
      .insert(messageSnippets)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: data.name, subject: data.subject, body: data.body, createdBy: scope.userId })
      .returning({ id: messageSnippets.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(NOT_ALLOWED);
    throw error;
  }
}

export async function updateSnippet(tx: UserTx, subAccountId: string, id: string, input: SnippetInput) {
  const data = snippetInput.parse(input);
  try {
    const rows = await tx
      .update(messageSnippets)
      .set({ name: data.name, subject: data.subject, body: data.body })
      .where(and(eq(messageSnippets.subAccountId, subAccountId), eq(messageSnippets.id, id)))
      .returning({ id: messageSnippets.id });
    if (!rows.length) throw new UserFacingError(NOT_ALLOWED);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(NOT_ALLOWED);
    throw error;
  }
}

export async function deleteSnippet(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx.delete(messageSnippets).where(and(eq(messageSnippets.subAccountId, subAccountId), eq(messageSnippets.id, id))).returning({ id: messageSnippets.id });
  if (!rows.length) throw new UserFacingError(NOT_ALLOWED);
}

/**
 * A snippet with its merge fields filled: the contact's fields ({{contact.*}}), custom values, the business and agency
 * names, and the person inserting it ({{user.name}}, {{user.first_name}}, {{user.email}}). Without a contact, contact
 * tags use their fallbacks.
 */
export async function fillSnippet(tx: UserTx, subAccountId: string, snippetId: string, opts: { contactId?: string | null; userId: string; now?: Date }) {
  const [snip] = await tx
    .select({ subject: messageSnippets.subject, body: messageSnippets.body })
    .from(messageSnippets)
    .where(and(eq(messageSnippets.subAccountId, subAccountId), eq(messageSnippets.id, snippetId)));
  if (!snip) throw new UserFacingError("That snippet is gone.");
  const [account] = await tx
    .select({ name: subAccounts.name, agencyName: agencies.name, timezone: subAccounts.timezone, phone: subAccounts.businessPhone, address: subAccounts.businessAddress })
    .from(subAccounts)
    .innerJoin(agencies, eq(agencies.id, subAccounts.agencyId))
    .where(eq(subAccounts.id, subAccountId));
  const [me] = await tx.select({ fullName: profiles.fullName, email: profiles.email }).from(profiles).where(eq(profiles.id, opts.userId));
  const contact = opts.contactId ? await getContact(tx, subAccountId, opts.contactId) : null;
  const ctx = buildMergeContext({
    contact,
    contactFields: contact ? await listCustomFields(tx, subAccountId) : [],
    values: await listCustomValues(tx, subAccountId),
    locationName: account?.name,
    locationPhone: account?.phone,
    locationAddress: account?.address,
    agencyName: account?.agencyName,
  });
  const fullName = me?.fullName?.trim() || "";
  ctx.user = { name: fullName, first_name: fullName.split(/\s+/)[0] ?? "", email: me?.email ?? "" };
  ctx.timeZone = account?.timezone;
  if (opts.now) ctx.now = opts.now;
  return { subject: renderTemplate(snip.subject, ctx).trim(), body: renderTemplate(snip.body, ctx).trim() };
}
