import { communities, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { deliverMessage, type QueuedMessage } from "./conversations";
import { isPermissionDenied, UserFacingError } from "./errors";
import type { MemberMessageAttachment } from "./member-message-files";
import type { TransportFactory } from "./messaging-providers";
import { memberPortalUrl } from "./portal-address";

/**
 * Messages (docs/COMMUNITY.md "Messages"): portal members' one-to-one and group conversations, live updates, read
 * receipts, files and reports. Members have no Supabase session, so the portal's side runs withService after the
 * signed student session (portalTx) through the app.student_message_* functions, which check the member is in the
 * thread themselves. The team's side (settings, counts, reports) runs as the signed-in person (RLS); the team never
 * reads messages.
 */

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isThreadId = (v: string) => uuid.test(v);

export * from "./member-messages-view";
import type { GroupChatMode, Inbox, MessageFile, MessagePerson, NewChatPerson, Thread } from "./member-messages-view";

async function one<T>(tx: UserTx, q: ReturnType<typeof sql>) {
  const [r] = await tx.execute<{ v: T | null }>(sql`select ${q} as v`);
  return r?.v ?? null;
}

/** The database's own sentence ("you can't message this member"), as a UserFacingError. */
function friendly(error: unknown): never {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  if ((cause?.code === "22023" || cause?.code === "42501") && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
  throw error;
}
async function attempt<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    friendly(error);
  }
}

const ids = (list: string[]) => sql`${`{${list.filter((x) => uuid.test(x)).join(",")}}`}::uuid[]`;
const files = (list: MemberMessageAttachment[] | undefined) => sql`${JSON.stringify(list ?? [])}::jsonb`;

// ── Portal side (withService after the signed student session) ───────────────────────────────────────────────

/** The member's conversations in this portal; null without portal access. */
export function studentInbox(tx: UserTx, sub: string, me: string) {
  return one<Inbox>(tx, sql`app.student_message_inbox(${sub}::uuid, ${me}::uuid)`);
}

/** A conversation the member is in: the latest messages, or those changed since `after`, or the page before `before`. */
export function studentThread(tx: UserTx, sub: string, me: string, threadId: string, o: { after?: string | null; before?: string | null } = {}) {
  if (!uuid.test(threadId)) return Promise.resolve(null);
  const ts = (v: string | null | undefined) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
  return one<Thread>(tx, sql`app.student_message_thread(${sub}::uuid, ${me}::uuid, ${threadId}::uuid, ${ts(o.after)}::timestamptz, ${ts(o.before)}::timestamptz)`);
}

/** Marks the conversation read up to now (only when something new arrived). */
export async function readThread(tx: UserTx, sub: string, me: string, threadId: string) {
  if (!uuid.test(threadId)) return false;
  return (await one<boolean>(tx, sql`app.student_message_read(${sub}::uuid, ${me}::uuid, ${threadId}::uuid)`)) === true;
}

/** The DM with another member in this portal, if there is one. */
export function studentDmThread(tx: UserTx, sub: string, me: string, other: string) {
  if (!uuid.test(other)) return Promise.resolve(null);
  return one<string>(tx, sql`app.student_message_dm(${sub}::uuid, ${me}::uuid, ${other}::uuid)`);
}

/** Someone to start a DM with; null when they aren't in the portal (or chat is off). */
export function studentNewChatPerson(tx: UserTx, sub: string, me: string, other: string) {
  if (!uuid.test(other)) return Promise.resolve(null);
  return one<NewChatPerson>(tx, sql`app.student_message_person(${sub}::uuid, ${me}::uuid, ${other}::uuid)`);
}

/** People in this portal the member can message or add to a group (search by name, up to 30). */
export async function studentMessagePeople(tx: UserTx, sub: string, me: string, q = "") {
  return (await one<MessagePerson[]>(tx, sql`app.student_message_people(${sub}::uuid, ${me}::uuid, ${q.slice(0, 80)})`)) ?? [];
}

/** Sends to a thread the member is in. Returns the message id. */
export async function sendThreadMessage(tx: UserTx, sub: string, me: string, threadId: string, input: { body?: string | null; replyTo?: string | null; files?: MemberMessageAttachment[] }) {
  if (!uuid.test(threadId)) throw new UserFacingError("You can't send messages here.");
  const reply = input.replyTo && uuid.test(input.replyTo) ? input.replyTo : null;
  return attempt(async () => {
    const id = await one<string>(tx, sql`app.student_message_send(${sub}::uuid, ${me}::uuid, ${threadId}::uuid, ${(input.body ?? "").slice(0, 5000)}, ${reply}::uuid, ${files(input.files)})`);
    if (!id) throw new UserFacingError("Couldn't send. Please try again.");
    return id;
  });
}

/** The first message to another member: starts the DM (or finds it) and sends. */
export async function sendDirectMessage(tx: UserTx, sub: string, me: string, other: string, input: { body?: string | null; files?: MemberMessageAttachment[] }) {
  if (!uuid.test(other)) throw new UserFacingError("You can't message this member.");
  return attempt(async () => {
    const r = await one<{ thread_id: string; message_id: string }>(tx, sql`app.student_message_send_dm(${sub}::uuid, ${me}::uuid, ${other}::uuid, ${(input.body ?? "").slice(0, 5000)}, ${files(input.files)})`);
    if (!r) throw new UserFacingError("Couldn't send. Please try again.");
    return { threadId: r.thread_id, messageId: r.message_id };
  });
}

/** Edits the member's own message (within 15 minutes). */
export async function editThreadMessage(tx: UserTx, sub: string, me: string, messageId: string, body: string) {
  if (!uuid.test(messageId)) throw new UserFacingError("You can't edit this message.");
  return attempt(async () => (await one<boolean>(tx, sql`app.student_message_edit(${sub}::uuid, ${me}::uuid, ${messageId}::uuid, ${body.slice(0, 5000)})`)) === true);
}

/** Deletes the member's own message; returns the storage keys of its files, for the caller to remove. */
export async function deleteThreadMessage(tx: UserTx, sub: string, me: string, messageId: string) {
  if (!uuid.test(messageId)) throw new UserFacingError("You can't delete this message.");
  return attempt(async () => (await one<string[]>(tx, sql`app.student_message_delete(${sub}::uuid, ${me}::uuid, ${messageId}::uuid)`)) ?? []);
}

/** Mute, pin or archive a conversation for the member. */
export async function setThreadFlag(tx: UserTx, sub: string, me: string, threadId: string, what: "muted" | "pinned" | "archived", on: boolean) {
  if (!uuid.test(threadId)) return false;
  return (await one<boolean>(tx, sql`app.student_message_flag(${sub}::uuid, ${me}::uuid, ${threadId}::uuid, ${what}, ${on})`)) === true;
}

/** Starts a group with a name and people; returns its id. */
export async function createGroupThread(tx: UserTx, sub: string, me: string, input: { title: string; members: string[]; photoKey?: string | null }) {
  return attempt(async () => {
    const id = await one<string>(tx, sql`app.student_message_create_group(${sub}::uuid, ${me}::uuid, ${input.title.slice(0, 200)}, ${ids(input.members)}, ${input.photoKey ?? null})`);
    if (!id) throw new UserFacingError("Couldn't start the group. Please try again.");
    return id;
  });
}

/** Renames a group or changes its photo (owner and admins); returns the old photo's key when it was replaced. */
export async function updateGroupThread(tx: UserTx, sub: string, me: string, threadId: string, input: { title?: string | null; photoKey?: string | null; clearPhoto?: boolean }) {
  if (!uuid.test(threadId)) throw new UserFacingError("Only the group's admins can change it.");
  return attempt(async () => {
    const r = await one<{ old_photo: string | null }>(
      tx,
      sql`app.student_message_group_update(${sub}::uuid, ${me}::uuid, ${threadId}::uuid, ${input.title ?? null}, ${input.photoKey ?? null}, ${input.clearPhoto ?? false})`,
    );
    return r?.old_photo ?? null;
  });
}

/** Adds people to a group (owner and admins); returns how many were added. */
export async function addGroupMembers(tx: UserTx, sub: string, me: string, threadId: string, members: string[]) {
  if (!uuid.test(threadId)) throw new UserFacingError("Only the group's admins can add people.");
  return attempt(async () => (await one<number>(tx, sql`app.student_message_group_add(${sub}::uuid, ${me}::uuid, ${threadId}::uuid, ${ids(members)})`)) ?? 0);
}

/** Leaves a group, or (owner and admins) removes someone from it. */
export async function leaveGroupThread(tx: UserTx, sub: string, me: string, threadId: string, who?: string | null) {
  if (!uuid.test(threadId)) throw new UserFacingError("You aren't in this group.");
  const target = who && uuid.test(who) ? who : null;
  return attempt(async () => (await one<boolean>(tx, sql`app.student_message_group_leave(${sub}::uuid, ${me}::uuid, ${threadId}::uuid, ${target}::uuid)`)) === true);
}

/** The owner makes someone an admin, or back to a member. */
export async function setGroupRole(tx: UserTx, sub: string, me: string, threadId: string, who: string, role: "admin" | "member") {
  if (!uuid.test(threadId) || !uuid.test(who)) throw new UserFacingError("Only the group's owner can change admins.");
  return attempt(async () => (await one<boolean>(tx, sql`app.student_message_group_role(${sub}::uuid, ${me}::uuid, ${threadId}::uuid, ${who}::uuid, ${role})`)) === true);
}

/** A file the member may open (they're in its thread): its storage key, name and type. */
export function studentMessageFile(tx: UserTx, sub: string, me: string, attachmentId: string) {
  if (!uuid.test(attachmentId)) return Promise.resolve(null);
  return one<{ key: string; name: string; mime: string; kind: MessageFile["kind"] }>(tx, sql`app.student_message_file(${sub}::uuid, ${me}::uuid, ${attachmentId}::uuid)`);
}

/** A group's photo key, for its members. */
export function studentGroupPhoto(tx: UserTx, sub: string, me: string, threadId: string) {
  if (!uuid.test(threadId)) return Promise.resolve(null);
  return one<string>(tx, sql`app.student_message_photo(${sub}::uuid, ${me}::uuid, ${threadId}::uuid)`);
}

export const REPORT_REASONS = ["spam", "harassment", "inappropriate", "scam", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  spam: "Spam",
  harassment: "Harassment or bullying",
  inappropriate: "Inappropriate content",
  scam: "Scam or fraud",
  other: "Something else",
};

/** A member reports a conversation or one message (sharing that message's text only if they chose to). */
export async function reportThread(tx: UserTx, sub: string, me: string, input: { threadId: string; messageId?: string | null; reason: string; note?: string | null; share?: boolean }) {
  if (!uuid.test(input.threadId)) throw new UserFacingError("You can't report this conversation.");
  const message = input.messageId && uuid.test(input.messageId) ? input.messageId : null;
  return attempt(async () =>
    one<string>(tx, sql`app.student_message_report(${sub}::uuid, ${me}::uuid, ${input.threadId}::uuid, ${message}::uuid, ${input.reason}, ${input.note ?? null}, ${input.share ?? false})`),
  );
}

/**
 * After a message: emails the people the database says to (not while they're reading, once per conversation every 6
 * hours, not muted, reply emails on). Each email is recorded in the team's conversation with that contact, so it never
 * contains the message, only who wrote and a link. Returns how many were queued.
 */
export async function sendMessageNotices(tx: UserTx, messageId: string, origin: string, deps: { transport?: TransportFactory } = {}) {
  if (!uuid.test(messageId)) return 0;
  type Notice = { sub_account_id: string; portal_id: string; contact_id: string; email: string; by: string; business: string; thread_id: string; group: string | null };
  const list = (await one<Notice[]>(tx, sql`app.member_message_notices(${messageId}::uuid)`)) ?? [];
  let sent = 0;
  for (const n of list) {
    const portal = await memberPortalUrl(tx, n.portal_id, origin);
    const subject = n.group ? `${n.by} wrote in ${n.group}` : `${n.by} sent you a message`;
    const where = n.group ? `in the group "${n.group}" in the ${n.business} community` : `in the ${n.business} community`;
    const body = `${n.by} sent you a message ${where}.\n\nRead and reply: ${portal}/messages/${n.thread_id}\n\nTo stop these emails, turn off reply emails in your profile, or mute the conversation: ${portal}/account\n\n${n.business}`;
    const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${n.sub_account_id}, ${n.contact_id}, ${subject}, ${body}) as id`);
    if (!row?.id) continue;
    const q: QueuedMessage = { messageId: row.id, subAccountId: n.sub_account_id, channel: "email", to: n.email, subject, body, portal: true };
    await deliverMessage(tx, q, deps);
    sent++;
  }
  return sent;
}

// ── Team side (as the signed-in person, RLS) ─────────────────────────────────────────────────────────────────

export type MemberChatSettings = { enabled: boolean; groupMode: GroupChatMode; communityId: string | null; portalId: string | null };

/** The main community's member chat settings (a portal, or the account's first). Null without the community module. */
export async function getMemberChatSettings(tx: UserTx, subAccountId: string, portalId?: string | null): Promise<MemberChatSettings | null> {
  const [row] = await tx
    .select({ id: communities.id, portalId: communities.portalId, on: communities.memberChat, mode: communities.memberGroupChatMode })
    .from(communities)
    .where(and(eq(communities.subAccountId, subAccountId), eq(communities.kind, "general"), eq(communities.portalId, portalId ?? subAccountId)))
    .limit(1);
  if (!row) return { enabled: false, groupMode: "everyone", communityId: null, portalId: portalId ?? subAccountId };
  return { enabled: row.on, groupMode: row.mode as GroupChatMode, communityId: row.id, portalId: row.portalId };
}

const settingsInput = z.object({
  enabled: z.boolean().optional(),
  groupMode: z.enum(["everyone", "team", "off"], { message: "Group chats are everyone, team or off." }).optional(),
});

/** Turns member chat on or off and sets who can start group chats (community admins; RLS). */
export async function setMemberChatSettings(tx: UserTx, subAccountId: string, input: z.input<typeof settingsInput>, portalId?: string | null) {
  const v = settingsInput.parse(input);
  if (v.enabled === undefined && v.groupMode === undefined) return getMemberChatSettings(tx, subAccountId, portalId);
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(communities)
      .set({ ...(v.enabled === undefined ? {} : { memberChat: v.enabled }), ...(v.groupMode === undefined ? {} : { memberGroupChatMode: v.groupMode }) })
      .where(and(eq(communities.subAccountId, subAccountId), eq(communities.kind, "general"), eq(communities.portalId, portalId ?? subAccountId)))
      .returning({ id: communities.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change the community settings.");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("Only admins can change the community settings. If this portal has no community yet, open Community first.");
  return getMemberChatSettings(tx, subAccountId, portalId);
}

export type MemberChatStats = { conversations: number; groups: number; messages_7d: number; messages_30d: number; active_members_7d: number; open_reports: number };

/** Counts only, never content (community module). */
export async function memberChatStats(tx: UserTx, subAccountId: string, portalId?: string | null): Promise<MemberChatStats> {
  try {
    return (await one<MemberChatStats>(tx, sql`app.member_chat_stats(${subAccountId}::uuid, ${portalId ?? null}::uuid)`))!;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Member chat needs the Community module in this account.");
    throw error;
  }
}

export type MemberChatReport = {
  id: string;
  portal_id: string;
  reason: ReportReason;
  note: string | null;
  snapshot: string | null;
  status: "open" | "resolved" | "dismissed";
  created_at: string;
  resolved_at: string | null;
  resolution_note: string | null;
  thread_id: string;
  about_message: boolean;
  thread_kind: "dm" | "group";
  reporter_contact_id: string;
  reporter_name: string;
  reported_contact_id: string | null;
  reported_name: string | null;
  resolved_by_name: string | null;
};

/** Members' reports, newest first (community module). */
export async function listMemberChatReports(tx: UserTx, subAccountId: string, o: { status?: "open" | "resolved" | "dismissed" | "all"; limit?: number } = {}) {
  try {
    return (await one<MemberChatReport[]>(tx, sql`app.member_chat_reports(${subAccountId}::uuid, ${o.status ?? "all"}, ${o.limit ?? 50}::int)`)) ?? [];
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Member chat reports need the Community module in this account.");
    throw error;
  }
}

/** Resolves, dismisses or reopens a report ("Moderate the community", or account admins). */
export async function resolveMemberChatReport(tx: UserTx, reportId: string, status: "resolved" | "dismissed" | "open", note?: string | null) {
  const id = z.uuid("Pick a report").parse(reportId);
  try {
    return (await one<boolean>(tx, sql`app.resolve_member_chat_report(${id}::uuid, ${status}, ${note ?? null})`)) === true;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError('Resolving reports needs "Moderate the community" in this account.');
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "22023") throw new UserFacingError("Pick resolved, dismissed or open.");
    throw error;
  }
}
