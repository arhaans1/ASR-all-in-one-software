import { conversations, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";

/**
 * Bulk actions in the inbox (docs/CONVERSATIONS.md "Bulk actions"), like GoHighLevel's: tick conversations in the list,
 * then mark them read or unread, close or reopen them, star or unstar them, or assign them to a team member (or nobody).
 * Read and written as the person, so row-level security decides which threads they can change.
 */

export const CONVERSATION_BULK_MAX = 200;

export const conversationBulkInput = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["read", "unread", "close", "reopen", "star", "unstar"]) }),
  z.object({ action: z.literal("assign"), userId: z.uuid().nullable() }),
]);
export type ConversationBulkInput = z.input<typeof conversationBulkInput>;

/** Parses the inbox's bulk menu value: "read", "close", "assign:<user id>", "assign:" (nobody), … */
export function parseConversationBulkAction(value: string): ConversationBulkInput | null {
  if (value.startsWith("assign:")) {
    const id = value.slice(7);
    return id === "" ? { action: "assign", userId: null } : z.uuid().safeParse(id).success ? { action: "assign", userId: id } : null;
  }
  const r = conversationBulkInput.safeParse({ action: value });
  return r.success ? r.data : null;
}

/** Applies one action to the picked conversations; returns how many changed. */
export async function bulkUpdateConversations(tx: UserTx, subAccountId: string, ids: string[], input: ConversationBulkInput): Promise<number> {
  const picked = [...new Set(z.array(z.uuid()).parse(ids))];
  if (!picked.length) throw new UserFacingError("Tick at least one conversation.");
  if (picked.length > CONVERSATION_BULK_MAX) throw new UserFacingError(`Pick up to ${CONVERSATION_BULK_MAX} conversations at a time.`);
  const d = conversationBulkInput.parse(input);
  let set: Partial<typeof conversations.$inferInsert>;
  if (d.action === "assign") set = { assignedUserId: d.userId };
  else if (d.action === "read") set = { unreadCount: 0 };
  else if (d.action === "unread") set = { unreadCount: sql<number>`greatest(${conversations.unreadCount}, 1)` as unknown as number };
  else if (d.action === "close" || d.action === "reopen") set = { status: d.action === "close" ? "closed" : "open" };
  else set = { starred: d.action === "star" };
  try {
    const rows = await tx
      .update(conversations)
      .set(set)
      .where(and(eq(conversations.subAccountId, subAccountId), inArray(conversations.id, picked)))
      .returning({ id: conversations.id });
    return rows.length;
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "23514") throw new UserFacingError("That person doesn't work in this account.");
    throw error;
  }
}
