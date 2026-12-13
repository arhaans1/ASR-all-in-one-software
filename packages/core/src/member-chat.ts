import { communities, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { deliverMessage, type QueuedMessage } from "./conversations";
import { isPermissionDenied, UserFacingError } from "./errors";
import { memberPortalUrl } from "./portal-address";
import type { TransportFactory } from "./messaging-providers";

// Member chat (docs/COMMUNITY.md "Member chat"): portal members message each other one to one. Private to the two
// members; the portal functions run withService after the signed student session.

const uuid = /^[0-9a-f-]{36}$/i;

/** Team side: turn member chat on or off for the account's main community (community admins). */
export async function setMemberChat(tx: UserTx, subAccountId: string, on: boolean) {
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(communities)
      .set({ memberChat: on })
      .where(and(eq(communities.subAccountId, subAccountId), eq(communities.kind, "general")))
      .returning({ id: communities.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change the community settings.");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("Only admins can change the community settings.");
}

export type ChatSummary = { id: string; contact_id: string; name: string; last_at: string; last_body: string | null; last_from_me: boolean; active: boolean; unread: number };
export type MemberChatMessage = { id: string; body: string; at: string; mine: boolean };
export type ChatThread = { other: { contact_id: string; name: string }; can_send: boolean; blocked_by_me: boolean; blocked_me: boolean; messages: MemberChatMessage[] };

async function one<T>(tx: UserTx, q: ReturnType<typeof sql>) {
  const [r] = await tx.execute<{ v: T | null }>(sql`select ${q} as v`);
  return r?.v ?? null;
}

/** The member's conversations, newest first; null without portal access. */
export async function studentChats(tx: UserTx, sub: string, me: string) {
  return one<{ enabled: boolean; chats: ChatSummary[] }>(tx, sql`app.student_chats(${sub}::uuid, ${me}::uuid)`);
}

/** Unread messages, for the Chats tab badge; null when chat is off (no Chats tab). */
export async function studentChatUnread(tx: UserTx, sub: string, me: string) {
  return one<number>(tx, sql`app.student_chat_unread(${sub}::uuid, ${me}::uuid)`);
}

/** One conversation (opening it marks it read); null when that member isn't there for this one. */
export async function studentChat(tx: UserTx, sub: string, me: string, other: string) {
  if (!uuid.test(other)) return null;
  return one<ChatThread>(tx, sql`app.student_chat(${sub}::uuid, ${me}::uuid, ${other}::uuid)`);
}

/** Sends a message; returns its id. Errors come back as UserFacingError. */
export async function sendStudentChat(tx: UserTx, sub: string, me: string, other: string, body: string) {
  if (!uuid.test(other)) throw new UserFacingError("You can't message this member.");
  try {
    const id = await one<string>(tx, sql`app.student_send_chat(${sub}::uuid, ${me}::uuid, ${other}::uuid, ${body.slice(0, 5000)})`);
    if (!id) throw new UserFacingError("Couldn't send. Please try again.");
    return id;
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if ((cause?.code === "22023" || cause?.code === "42501") && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
    throw error;
  }
}

/** Blocks or unblocks another member. */
export async function blockMember(tx: UserTx, sub: string, me: string, other: string, on: boolean) {
  if (!uuid.test(other)) return false;
  return (await one<boolean>(tx, sql`app.student_block_member(${sub}::uuid, ${me}::uuid, ${other}::uuid, ${on})`)) === true;
}

/**
 * After a message: emails the other member when the database says so (not while they're reading, once per
 * conversation every 6 hours, reply emails on). The email is recorded in the team's conversation with the contact,
 * so it never contains the message, only who wrote and a link.
 */
export async function sendChatNotice(tx: UserTx, messageId: string, origin: string, deps: { transport?: TransportFactory } = {}) {
  const n = await one<{ sub_account_id: string; contact_id: string; email: string; from_contact_id: string; by: string; business: string }>(tx, sql`app.member_chat_notice(${messageId}::uuid)`);
  if (!n) return null;
  const portal = await memberPortalUrl(tx, n.sub_account_id, origin);
  const subject = `${n.by} sent you a message`;
  const body = `${n.by} sent you a message in the ${n.business} community.\n\nRead and reply: ${portal}/chats/${n.from_contact_id}\n\nTo stop these emails, turn off reply emails in your profile: ${portal}/account\n\n${n.business}`;
  const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${n.sub_account_id}, ${n.contact_id}, ${subject}, ${body}) as id`);
  if (!row?.id) return null;
  const q: QueuedMessage = { messageId: row.id, subAccountId: n.sub_account_id, channel: "email", to: n.email, subject, body, portal: true };
  await deliverMessage(tx, q, deps);
  return row.id;
}

