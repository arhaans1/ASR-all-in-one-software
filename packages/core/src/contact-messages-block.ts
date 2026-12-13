import { contacts, profiles, type UserTx } from "@asr/db";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";

/**
 * "Block messages from this contact" (docs/CONVERSATIONS.md "Blocking a contact"). While blocked, the contact's
 * inbound messages on every channel are dropped in the database (`drop_blocked_inbound` on messages,
 * `drop_blocked_comment` on Facebook / Instagram comments): no unread count, notification, automation or AI reply,
 * and their conversation leaves the inbox. Their earlier messages stay. Nothing is sent to them and nothing changes at
 * Meta. Runs as the signed-in person: `app.set_contact_messages_blocked` checks "Send messages" and that they can see
 * the contact.
 */
const NEEDS = 'Blocking a contact needs "Send messages" in this account.';

function dbMessage(error: unknown): string {
  const e = error as { message?: string; cause?: { message?: string } } | null;
  return String(e?.cause?.message ?? e?.message ?? "");
}

/** Blocks or unblocks; returns whether anything changed (false: it already was). */
export async function setContactMessagesBlocked(tx: UserTx, contactId: string, blocked: boolean): Promise<boolean> {
  const id = z.uuid("Pick a contact").parse(contactId);
  try {
    const [row] = (await tx.execute<{ r: boolean }>(sql`select app.set_contact_messages_blocked(${id}, ${blocked}) as r`)) as unknown as { r: boolean }[];
    return row?.r === true;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(NEEDS);
    if (hasPgCode(error, "22023")) throw new UserFacingError(dbMessage(error) || "This contact can't be blocked.");
    throw error;
  }
}

export type BlockedContact = { contactId: string; name: string; email: string | null; phone: string | null; blockedAt: Date; blockedBy: string | null };

/** Contacts whose messages are blocked in this account, newest first (contacts RLS applies). */
export async function listMessageBlockedContacts(tx: UserTx, subAccountId: string): Promise<BlockedContact[]> {
  const rows = await tx
    .select({
      contactId: contacts.id,
      name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, ${contacts.phone}, 'Contact')`,
      email: contacts.email,
      phone: contacts.phone,
      blockedAt: contacts.messagesBlockedAt,
      blockedBy: profiles.fullName,
    })
    .from(contacts)
    .leftJoin(profiles, eq(profiles.id, contacts.messagesBlockedBy))
    .where(and(eq(contacts.subAccountId, subAccountId), isNotNull(contacts.messagesBlockedAt)))
    .orderBy(desc(contacts.messagesBlockedAt))
    .limit(500);
  return rows.map((r) => ({ ...r, blockedAt: r.blockedAt! }));
}
