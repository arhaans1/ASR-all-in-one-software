import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { CONVERSATION_BULK_MAX } from "./conversation-bulk";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";

/**
 * "Delete message" / "Delete conversation" (docs/CONVERSATIONS.md "Deleting messages and conversations"). Removes them
 * from the app only: no email, WhatsApp, Facebook or Instagram call is made, so the original stays wherever it was sent
 * or received. The contact and their other history stay. Runs as the signed-in person: the database functions check
 * "Send messages" and that they can see the conversation, and the audit log records who deleted what.
 */
export const DELETE_ONLY_IN_APP =
  "This removes it from the app only. It isn't deleted from the original email, WhatsApp, Facebook or Instagram, and the contact can still see it there.";

const NEEDS = (what: string) => `Deleting ${what} needs "Send messages" in this account.`;

function friendly(what: string) {
  return (error: unknown): never => {
    if (isPermissionDenied(error)) throw new UserFacingError(NEEDS(what));
    if (hasPgCode(error, "22023")) throw new UserFacingError(`Pick up to ${CONVERSATION_BULK_MAX} conversations at a time.`);
    throw error;
  };
}

/** Deletes one message (inbound, outbound or note); returns false when it was already gone. */
export async function deleteConversationMessage(tx: UserTx, messageId: string): Promise<boolean> {
  const id = z.uuid("Pick a message").parse(messageId);
  const rows = (await tx.execute<{ ok: boolean }>(sql`select app.delete_conversation_message(${id}::uuid) as ok`).catch(friendly("messages"))) as unknown as { ok: boolean }[];
  return rows[0]?.ok === true;
}

/** Deletes conversations with all their messages (up to 200); returns how many were deleted. */
export async function deleteConversations(tx: UserTx, subAccountId: string, ids: string[]): Promise<number> {
  const sub = z.uuid().parse(subAccountId);
  const picked = [...new Set(z.array(z.uuid()).parse(ids))];
  if (!picked.length) throw new UserFacingError("Tick at least one conversation.");
  if (picked.length > CONVERSATION_BULK_MAX) throw new UserFacingError(`Pick up to ${CONVERSATION_BULK_MAX} conversations at a time.`);
  const list = sql`array[${sql.join(picked.map((p) => sql`${p}::uuid`), sql`, `)}]::uuid[]`;
  const rows = (await tx.execute<{ n: number }>(sql`select app.delete_conversations(${sub}::uuid, ${list}) as n`).catch(friendly("conversations"))) as unknown as { n: number }[];
  return Number(rows[0]?.n ?? 0);
}
