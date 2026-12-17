/**
 * The Communication Hub (docs/COMM-HUB.md): the agency's Client Hub (one chat per client account, split into topics,
 * with threads), Internal Team, groups the owner makes, DMs between teammates, and the client's own Team Chat.
 * Everything here runs as the signed-in person: reads go through row-level security and every change through an
 * app.comm_* function that checks them first (migration 1454). Chat files are stored by the web app with the server's
 * keys only after app.comm_can_post passed for the person (see the "Files" section and CLAUDE.md).
 */
import { type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { mediaPublicUrl } from "./ai-gen/images";
import { hasPgCode, UserFacingError } from "./errors";
import { libraryStorage, type FileStorage } from "./file-storage";
import { checkLibraryDocument, sniffLibraryDocument } from "./library";
import { LIBRARY_DOC_MIMES, libraryDocMime } from "./library-client";
import { sniffMedia } from "./media-import";
import { pushPublicKey, sendPush, type PushSubscriptionKeys } from "./push";
import { r2Client, r2Config, r2PublicUrl, r2UploadHeaders, type R2Kind } from "./r2";

export type CommKind = "client" | "internal_team" | "internal_group" | "dm";

/** Messages are loaded this many at a time (older ones on "Load earlier"). */
export const COMM_PAGE_SIZE = 50;
export const COMM_MESSAGE_MAX = 5000;
export const COMM_FILES_PER_MESSAGE = 10;
/** The TEAM section of the rail shows this many rows before "See more". */
export const COMM_TEAM_ROWS = 6;

/** The database's own checks (42501 not allowed, 22023 bad input, 23505 a name that's taken) as messages people see. */
function friendly(error: unknown): never {
  if (hasPgCode(error, "42501") || hasPgCode(error, "22023") || hasPgCode(error, "23505")) {
    const e = error as { message?: string; cause?: { message?: string } };
    const raw = String(e.cause?.message ?? e.message ?? "").replace(/^.*?:\s*/, "").trim();
    const text = hasPgCode(error, "42501") && (!raw || raw === "not allowed") ? "You can't do that here." : raw || "That didn't work.";
    throw new UserFacingError(text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? "" : "."));
  }
  throw error;
}

async function call<T>(tx: UserTx, query: ReturnType<typeof sql>): Promise<T> {
  try {
    const rows = await tx.execute<{ v: T }>(query);
    return rows[0]!.v;
  } catch (error) {
    friendly(error);
  }
}

// ── The rail ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type CommLast = { body: string; at: string; author: string | null; topic: string | null; files: number; deleted: boolean } | null;
type Summary = { last: CommLast; unread: number; last_message_at: string | null; conversation_id: string | null };
export type CommRail = {
  me: string;
  can_manage_groups: boolean;
  team: Summary & { members: number };
  groups: (Summary & { name: string; members: number })[];
  teammates: (Summary & { user_id: string; name: string; online: boolean })[];
  clients: (Summary & { sub_account_id: string; name: string; mine: boolean })[];
};

/** Everything the Client Hub's rail shows: Internal Team, your groups, teammates (DMs) and every client account. */
export function getCommHubRail(tx: UserTx, agencyId: string): Promise<CommRail> {
  return call<CommRail>(tx, sql`select app.comm_hub_rail(${agencyId}::uuid) as v`);
}

export type CommRailFilter = "all" | "mine" | "unread";

/** The client rows for a filter pill and the rail's search box (names only; messages are searched separately). */
export function filterCommClients(clients: CommRail["clients"], filter: CommRailFilter, query = ""): CommRail["clients"] {
  const q = query.trim().toLowerCase();
  return clients.filter((c) => (filter === "mine" ? c.mine : filter === "unread" ? c.unread > 0 : true) && (!q || c.name.toLowerCase().includes(q)));
}

/** The TEAM section's rows in order: Internal Team, then groups and DMs by newest message, DMs without messages last. */
export function commTeamRows(rail: CommRail) {
  type Row =
    | { kind: "internal"; key: string; name: string; unread: number; at: string | null; last: CommLast }
    | { kind: "group"; key: string; id: string; name: string; unread: number; at: string | null; last: CommLast }
    | { kind: "dm"; key: string; userId: string; name: string; unread: number; at: string | null; last: CommLast; online: boolean };
  const rows: Row[] = [
    ...rail.groups.map((g) => ({ kind: "group" as const, key: `group:${g.conversation_id}`, id: g.conversation_id!, name: g.name, unread: g.unread, at: g.last_message_at, last: g.last })),
    ...rail.teammates.map((p) => ({ kind: "dm" as const, key: `dm:${p.user_id}`, userId: p.user_id, name: p.name, unread: p.unread, at: p.last_message_at, last: p.last, online: p.online })),
  ];
  rows.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "") || a.name.localeCompare(b.name));
  return [{ kind: "internal" as const, key: "internal", name: "Internal Team", unread: rail.team.unread, at: rail.team.last_message_at, last: rail.team.last } as Row, ...rows];
}

// ── Conversations ────────────────────────────────────────────────────────────────────────────────────────────────

export function ensureCommClientConversation(tx: UserTx, subAccountId: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_ensure_client_conversation(${subAccountId}::uuid) as v`);
}
export function ensureCommInternalTeam(tx: UserTx, agencyId: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_ensure_internal_team(${agencyId}::uuid) as v`);
}
export function openCommDm(tx: UserTx, agencyId: string, otherUserId: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_open_dm(${agencyId}::uuid, ${otherUserId}::uuid) as v`);
}

export type CommTopic = { id: string; name: string; isDefault: boolean; archived: boolean; position: number; unread: number; lastAt: string | null };
export type CommPerson = { id: string; name: string; side: "agency" | "client" | "former"; current: boolean; manager: boolean; label: string | null; online: boolean };
export type CommConversation = {
  id: string;
  kind: CommKind;
  agencyId: string;
  subAccountId: string | null;
  name: string;
  archived: boolean;
  /** The other person in a DM. */
  otherUserId: string | null;
  muted: boolean;
  /** Can add, rename and archive topics (and move messages). */
  canManageTopics: boolean;
  canPost: boolean;
  /** The agency's own team (sees operator actions). */
  isOperator: boolean;
  topics: CommTopic[];
  people: CommPerson[];
};

/** One conversation with its topics (and your unread count in each) and its people. Null when you can't read it. */
export async function getCommConversation(tx: UserTx, conversationId: string, opts: { includeArchivedTopics?: boolean } = {}): Promise<CommConversation | null> {
  const [c] = await tx.execute<{
    id: string; kind: CommKind; agency_id: string; sub_account_id: string | null; name: string | null; archived: boolean; other: string | null;
    client_name: string | null; muted: boolean; manage: boolean; can_post: boolean; operator: boolean; people: CommPerson[];
  }>(sql`
    select c.id, c.kind, c.agency_id, c.sub_account_id, c.name, c.archived_at is not null as archived,
      case when c.kind = 'dm' then case when c.dm_user_a = auth.uid() then c.dm_user_b else c.dm_user_a end end as other,
      (select s.name from sub_accounts s where s.id = c.sub_account_id) as client_name,
      coalesce((select m.muted from comm_conversation_members m where m.conversation_id = c.id and m.user_id = auth.uid()), false) as muted,
      app.comm_can_manage_topics(c.id) as manage, app.comm_can_post(c.id) as can_post, app.comm_is_operator(c.id) as operator,
      app.comm_people(c.id) as people
    from comm_conversations c where c.id = ${conversationId}::uuid`);
  if (!c) return null;
  const topics = await tx.execute<{ id: string; name: string; is_default: boolean; archived: boolean; position: number; unread: number; last_at: string | null }>(sql`
    select t.id, t.name, t.is_default, t.archived_at is not null as archived, t.position,
      (select count(*)::int from comm_messages m
        where m.topic_id = t.id and m.kind = 'user' and m.deleted_at is null and m.author_user_id is distinct from auth.uid()
          and m.created_at > coalesce((select r.last_read_at from comm_reads r where r.user_id = auth.uid() and r.topic_id = t.id), '-infinity'::timestamptz)) as unread,
      (select max(m.created_at) from comm_messages m where m.topic_id = t.id and m.kind = 'user') as last_at
    from comm_topics t where t.conversation_id = ${conversationId}::uuid ${opts.includeArchivedTopics ? sql`` : sql`and t.archived_at is null`}
    order by t.is_default desc, t.archived_at nulls first, t.position, lower(t.name)`);
  const people = c.people ?? [];
  const name =
    c.kind === "client" ? (c.client_name ?? "Client")
    : c.kind === "internal_team" ? "Internal Team"
    : c.kind === "internal_group" ? (c.name ?? "Group")
    : (people.find((p) => p.id === c.other)?.name ?? "Teammate");
  return {
    id: c.id, kind: c.kind, agencyId: c.agency_id, subAccountId: c.sub_account_id, name, archived: c.archived, otherUserId: c.other,
    muted: c.muted, canManageTopics: c.manage, canPost: c.can_post, isOperator: c.operator,
    topics: [...topics].map((t) => ({ id: t.id, name: t.name, isDefault: t.is_default, archived: t.archived, position: t.position, unread: t.unread, lastAt: t.last_at })),
    people,
  };
}

/** Pick the topic to show: the asked one when it's in this conversation, else General. */
export function pickCommTopic(conv: Pick<CommConversation, "topics">, topicId?: string | null): CommTopic | null {
  return conv.topics.find((t) => t.id === topicId) ?? conv.topics.find((t) => t.isDefault) ?? conv.topics[0] ?? null;
}

/** A client user's unread messages in their account's Team Chat (the sidebar badge). */
export async function commClientUnread(tx: UserTx, subAccountId: string): Promise<number> {
  const [row] = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from comm_messages m
    join comm_conversations c on c.id = m.conversation_id and c.kind = 'client' and c.sub_account_id = ${subAccountId}::uuid
    where m.kind = 'user' and m.deleted_at is null and m.author_user_id is distinct from auth.uid()
      and (m.parent_id is null or m.also_in_topic or auth.uid() = any (m.mentions))
      and m.created_at > coalesce((select r.last_read_at from comm_reads r where r.user_id = auth.uid() and r.topic_id = m.topic_id), '-infinity'::timestamptz)`);
  return row?.n ?? 0;
}

/** All unread messages in the agency's chats for this person (the Client Hub nav badge). */
export async function commHubUnread(tx: UserTx, agencyId: string): Promise<number> {
  const [row] = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from comm_messages m
    join comm_conversations c on c.id = m.conversation_id and c.agency_id = ${agencyId}::uuid
    where m.kind = 'user' and m.deleted_at is null and m.author_user_id is distinct from auth.uid()
      and m.created_at > now() - interval '30 days'
      and m.created_at > coalesce((select r.last_read_at from comm_reads r where r.user_id = auth.uid() and r.topic_id = m.topic_id), '-infinity'::timestamptz)`);
  return row?.n ?? 0;
}

// ── Messages ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type CommFile = { id: string; name: string; mime: string; size: number; width: number | null; height: number | null; removed: boolean; image: boolean; video: boolean };
export type CommMovedEvent = { type: "moved"; by: string; by_name: string; from_topic: string; from_name: string; to_topic: string; to_name: string; message_id: string };
export type CommMessage = {
  id: string;
  topicId: string;
  parentId: string | null;
  kind: "user" | "system";
  body: string;
  authorId: string | null;
  authorName: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  alsoInTopic: boolean;
  mentions: string[];
  systemEvent: CommMovedEvent | null;
  /** Moved here from another topic (operators see where from). */
  movedFromName: string | null;
  replyCount: number;
  lastReplyAt: string | null;
  replyAuthors: string[];
  files: CommFile[];
};

type MessageRow = {
  id: string; topic_id: string; parent_id: string | null; kind: "user" | "system"; body: string; author_user_id: string | null; author_name: string | null;
  created_at: string; edited_at: string | null; deleted_at: string | null; also_in_topic: boolean; mentions: string[] | null; system_event: CommMovedEvent | null;
  moved_from_name: string | null; reply_count: number; last_reply_at: string | null; reply_authors: string[] | null; files: CommFile[] | null;
};

const messageColumns = sql`
  m.id, m.topic_id, m.parent_id, m.kind, m.body, m.author_user_id,
  (select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) from profiles p where p.id = m.author_user_id) as author_name,
  m.created_at, m.edited_at, m.deleted_at, m.also_in_topic, m.mentions, m.system_event,
  (select t.name from comm_topics t where t.id = m.moved_from_topic_id) as moved_from_name,
  (select count(*)::int from comm_messages r where r.parent_id = m.id and r.deleted_at is null) as reply_count,
  (select max(r.created_at) from comm_messages r where r.parent_id = m.id) as last_reply_at,
  (select array_agg(distinct r.author_user_id) from comm_messages r where r.parent_id = m.id and r.author_user_id is not null) as reply_authors,
  (select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.file_name, 'mime', a.mime, 'size', a.size_bytes, 'width', a.width, 'height', a.height,
     'removed', a.removed_at is not null, 'image', a.mime like 'image/%', 'video', a.mime like 'video/%') order by a.created_at)
   from comm_attachments a where a.message_id = m.id) as files`;

function toMessage(r: MessageRow, viewer: { isOperator: boolean }): CommMessage {
  return {
    id: r.id, topicId: r.topic_id, parentId: r.parent_id, kind: r.kind, body: r.deleted_at ? "" : r.body, authorId: r.author_user_id,
    authorName: r.author_name ?? (r.kind === "system" ? "" : "Former member"), createdAt: String(r.created_at), editedAt: r.edited_at ? String(r.edited_at) : null,
    deleted: !!r.deleted_at, alsoInTopic: r.also_in_topic, mentions: r.mentions ?? [], systemEvent: r.system_event,
    // Clients never see operator actions: no "moved from" note and no move lines.
    movedFromName: viewer.isOperator ? r.moved_from_name : null,
    replyCount: r.reply_count, lastReplyAt: r.last_reply_at ? String(r.last_reply_at) : null, replyAuthors: r.reply_authors ?? [],
    files: r.deleted_at ? [] : (r.files ?? []),
  };
}

/**
 * A topic's messages, oldest first: the newest COMM_PAGE_SIZE (or those before `before`). Thread replies show only
 * when sent to the topic too. Operator actions (a message moved away) are shown only to the agency's team.
 */
export async function listCommMessages(tx: UserTx, topicId: string, opts: { before?: string | null; limit?: number; isOperator: boolean }): Promise<{ messages: CommMessage[]; more: boolean }> {
  const limit = Math.min(Math.max(opts.limit ?? COMM_PAGE_SIZE, 1), 200);
  const rows = await tx.execute<MessageRow>(sql`
    select ${messageColumns} from comm_messages m
    where m.topic_id = ${topicId}::uuid and (m.parent_id is null or m.also_in_topic)
      ${opts.isOperator ? sql`` : sql`and m.kind = 'user'`}
      ${opts.before ? sql`and m.created_at < ${opts.before}::timestamptz` : sql``}
    order by m.created_at desc limit ${limit + 1}`);
  const list = [...rows];
  const more = list.length > limit;
  return { messages: list.slice(0, limit).reverse().map((r) => toMessage(r, opts)), more };
}

/** Messages after a time (the live feed's refetch), oldest first. Also returns thread replies, for open threads. */
export async function listCommMessagesSince(tx: UserTx, topicId: string, since: string, opts: { isOperator: boolean }): Promise<CommMessage[]> {
  const rows = await tx.execute<MessageRow>(sql`
    select ${messageColumns} from comm_messages m
    where m.topic_id = ${topicId}::uuid and (m.created_at > ${since}::timestamptz or m.edited_at > ${since}::timestamptz or m.deleted_at > ${since}::timestamptz)
      ${opts.isOperator ? sql`` : sql`and m.kind = 'user'`}
    order by m.created_at limit 200`);
  return [...rows].map((r) => toMessage(r, opts));
}

/** A thread: its first message and every reply, oldest first. Null when it isn't there for you. */
export async function getCommThread(tx: UserTx, rootId: string, opts: { isOperator: boolean }): Promise<{ root: CommMessage; replies: CommMessage[] } | null> {
  const rows = [...(await tx.execute<MessageRow>(sql`
    select ${messageColumns} from comm_messages m where (m.id = ${rootId}::uuid or m.parent_id = ${rootId}::uuid) and m.kind = 'user'
    order by m.parent_id nulls first, m.created_at`))];
  const root = rows.find((r) => r.id === rootId && !r.parent_id);
  if (!root) return null;
  return { root: toMessage(root, opts), replies: rows.filter((r) => r.parent_id === rootId).map((r) => toMessage(r, opts)) };
}

export const commPostInput = z.object({
  topicId: z.uuid(),
  body: z.string().max(COMM_MESSAGE_MAX, `Messages can be up to ${COMM_MESSAGE_MAX} characters.`).default(""),
  parentId: z.uuid().nullish(),
  alsoInTopic: z.boolean().default(false),
  mentions: z.array(z.uuid()).max(50).default([]),
});
export type CommPostInput = z.input<typeof commPostInput>;

/** A file already stored and checked by its bytes on the server, ready to attach. */
export type CheckedChatFile = { bucket: R2Kind; storage: FileStorage; path: string; name: string; mime: string; size: number; width: number | null; height: number | null };

/** Posts a message (or a thread reply). Files must have been stored and checked first (see finishChatUploads). */
export async function postCommMessage(tx: UserTx, input: CommPostInput, files: CheckedChatFile[] = []): Promise<string> {
  const v = commPostInput.parse(input);
  if (!v.body.trim() && !files.length) throw new UserFacingError("Write a message.");
  if (files.length > COMM_FILES_PER_MESSAGE) throw new UserFacingError(`Up to ${COMM_FILES_PER_MESSAGE} files at a time.`);
  const mentions = `{${v.mentions.join(",")}}`;
  return call<string>(tx, sql`select app.comm_post_message(${v.topicId}::uuid, ${v.body}, ${v.parentId ?? null}::uuid, ${v.alsoInTopic}, ${mentions}::uuid[], ${JSON.stringify(files)}::jsonb) as v`);
}

export function editCommMessage(tx: UserTx, messageId: string, body: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_edit_message(${messageId}::uuid, ${body}) as v`);
}
export function deleteCommMessage(tx: UserTx, messageId: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_delete_message(${messageId}::uuid) as v`);
}
/** Moves a message and its thread to another topic; returns the id of the line left behind. */
export function moveCommMessage(tx: UserTx, messageId: string, toTopicId: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_move_message(${messageId}::uuid, ${toTopicId}::uuid) as v`);
}
export function markCommRead(tx: UserTx, topicId: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_mark_read(${topicId}::uuid) as v`);
}

/** Who the @mention picker offers, and how a message's text shows a mention. */
export function commMentionToken(name: string) {
  return `@${name.replace(/\s+/g, " ").trim()}`;
}

/** The people mentioned in a message's text (by "@Full Name"), among those who can be mentioned. Longest names first. */
export function findCommMentions(body: string, people: { id: string; name: string }[]): string[] {
  const found = new Set<string>();
  const sorted = [...people].sort((a, b) => b.name.length - a.name.length);
  // Matched names are blanked out, so "@Priya Shah" isn't also "@Priya".
  let text = body.toLowerCase();
  for (const p of sorted) {
    const token = commMentionToken(p.name).toLowerCase();
    if (token.length < 2) continue;
    let i = text.indexOf(token);
    while (i >= 0) {
      const before = i > 0 ? text.charAt(i - 1) : "";
      const after = text.charAt(i + token.length);
      if ((!before || !/[\p{L}\p{N}._%+-]/u.test(before)) && (!after || !/[\p{L}\p{N}]/u.test(after))) {
        found.add(p.id);
        text = text.slice(0, i) + " ".repeat(token.length) + text.slice(i + token.length);
      }
      i = text.indexOf(token, i + 1);
    }
  }
  return [...found];
}

// ── Topics ───────────────────────────────────────────────────────────────────────────────────────────────────────

export function createCommTopic(tx: UserTx, conversationId: string, name: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_create_topic(${conversationId}::uuid, ${name}) as v`);
}
export function renameCommTopic(tx: UserTx, topicId: string, name: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_rename_topic(${topicId}::uuid, ${name}) as v`);
}
export function archiveCommTopic(tx: UserTx, topicId: string, archived = true): Promise<void> {
  return call<void>(tx, sql`select app.comm_archive_topic(${topicId}::uuid, ${archived}) as v`);
}

// ── Groups, mute, presence ───────────────────────────────────────────────────────────────────────────────────────

export type CommGroup = { id: string; name: string; archived: boolean; created_at: string; members: string[]; is_member: boolean };

export function listCommGroups(tx: UserTx, agencyId: string): Promise<CommGroup[]> {
  return call<CommGroup[]>(tx, sql`select app.comm_list_groups(${agencyId}::uuid) as v`);
}
export function createCommGroup(tx: UserTx, agencyId: string, name: string, memberIds: string[]): Promise<string> {
  return call<string>(tx, sql`select app.comm_create_group(${agencyId}::uuid, ${name}, ${`{${memberIds.join(",")}}`}::uuid[]) as v`);
}
export function renameCommGroup(tx: UserTx, groupId: string, name: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_update_group(${groupId}::uuid, ${name}) as v`);
}
export function setCommGroupMembers(tx: UserTx, groupId: string, memberIds: string[]): Promise<void> {
  return call<void>(tx, sql`select app.comm_set_group_members(${groupId}::uuid, ${`{${memberIds.join(",")}}`}::uuid[]) as v`);
}
export function archiveCommGroup(tx: UserTx, groupId: string, archived = true): Promise<void> {
  return call<void>(tx, sql`select app.comm_archive_group(${groupId}::uuid, ${archived}) as v`);
}
export function setCommMuted(tx: UserTx, conversationId: string, muted: boolean): Promise<void> {
  return call<void>(tx, sql`select app.comm_set_muted(${conversationId}::uuid, ${muted}) as v`);
}
export function commHeartbeat(tx: UserTx, agencyId: string, activeTopicId: string | null): Promise<void> {
  return call<void>(tx, sql`select app.comm_heartbeat(${agencyId}::uuid, ${activeTopicId}::uuid) as v`);
}
export function commTyping(tx: UserTx, topicId: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_typing(${topicId}::uuid) as v`);
}

export type CommSearchHit = {
  message_id: string; conversation_id: string; kind: CommKind; sub_account_id: string | null; name: string; other_user: string | null;
  topic_id: string; topic: string; thread: string | null; snippet: string; author: string; at: string;
};
export function searchCommHub(tx: UserTx, agencyId: string, query: string): Promise<CommSearchHit[]> {
  if (query.trim().length < 2) return Promise.resolve([]);
  return call<CommSearchHit[]>(tx, sql`select app.comm_search(${agencyId}::uuid, ${query}) as v`);
}

/** Where a conversation opens in the agency's Client Hub (URL search params). */
export function commHubHref(agencyId: string, c: { kind: CommKind; id: string; subAccountId?: string | null; otherUserId?: string | null }, extra: { topic?: string | null; thread?: string | null; tab?: string | null } = {}) {
  const p = new URLSearchParams();
  if (c.kind === "client" && c.subAccountId) p.set("c", c.subAccountId);
  else if (c.kind === "internal_team") p.set("team", "internal");
  else if (c.kind === "internal_group") p.set("team", `group:${c.id}`);
  else if (c.kind === "dm" && c.otherUserId) p.set("team", `dm:${c.otherUserId}`);
  if (extra.tab && extra.tab !== "chat") p.set("tab", extra.tab);
  if (extra.topic) p.set("topic", extra.topic);
  if (extra.thread) p.set("thread", extra.thread);
  return `/agency/${agencyId}/chat?${p.toString()}`;
}

// ── Files ────────────────────────────────────────────────────────────────────────────────────────────────────────
// Chat files go straight from the browser to storage on a one-time address (the app's server can't take bodies over
// ~4.5 MB). The address is made with the server's keys only after app.comm_can_post passed for the person; on post the
// server reads each file back, checks it by its bytes, and only then attaches it (removing it again if refused). In a
// client's chat the file becomes a Library file of that account ("Chat Uploads / # Topic"); internal chats keep their
// files in the private bucket under the agency's own folder, read only through a short signed link after an RLS read.

const MB = 1024 * 1024;
export const CHAT_IMAGE_MAX_BYTES = 15 * MB;
export const CHAT_FILE_MAX_BYTES = 25 * MB;
const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const VIDEO_EXT: Record<string, string> = { "video/mp4": "mp4", "video/quicktime": "mov" };
export const CHAT_ACCEPT = [...Object.keys(IMAGE_EXT), ...Object.keys(VIDEO_EXT), ".pdf", ".docx", ".pptx", ".ppt", ".xlsx"].join(",");

/** What a chat file the browser offers will be, or why it can't be sent. */
export function chatFileType(file: { name: string; type: string; size: number }): { mime: string; ext: string; kind: "image" | "video" | "doc" } | { problem: string } {
  if (!file.size) return { problem: `${file.name || "That file"} is empty.` };
  if (IMAGE_EXT[file.type]) {
    return file.size > CHAT_IMAGE_MAX_BYTES ? { problem: "Images can be up to 15 MB." } : { mime: file.type, ext: IMAGE_EXT[file.type]!, kind: "image" };
  }
  if (VIDEO_EXT[file.type]) {
    return file.size > CHAT_FILE_MAX_BYTES ? { problem: "Videos can be up to 25 MB here. Share bigger ones from the Library." } : { mime: file.type, ext: VIDEO_EXT[file.type]!, kind: "video" };
  }
  const doc = libraryDocMime(file.name, file.type);
  if (doc) return file.size > CHAT_FILE_MAX_BYTES ? { problem: "Files can be up to 25 MB." } : { mime: doc, ext: LIBRARY_DOC_MIMES[doc].ext, kind: "doc" };
  return { problem: "Send images (PNG, JPEG, WebP, GIF), MP4 or MOV videos, or PDF, Word, Excel and PowerPoint files." };
}

/** Where a chat upload goes: a client chat's images and videos to the public "media" bucket, documents (and every internal file) to "library". */
export function chatUploadTarget(conv: { id: string; kind: CommKind; agencyId: string; subAccountId: string | null }, type: { ext: string; kind: "image" | "video" | "doc" }, id: string = crypto.randomUUID()) {
  if (conv.kind === "client") {
    if (!conv.subAccountId) throw new UserFacingError("This chat can't take files.");
    return { bucket: (type.kind === "doc" ? "library" : "media") as R2Kind, path: `${conv.subAccountId}/chat/${id}.${type.ext}` };
  }
  return { bucket: "library" as R2Kind, path: `${conv.agencyId}/comm/${conv.id}/${id}.${type.ext}` };
}

/** True when `path` is one this conversation's uploads could have (checked again by the database on post). */
export function isChatUploadPath(conv: { id: string; kind: CommKind; agencyId: string; subAccountId: string | null }, bucket: string, path: string): boolean {
  const file = "[0-9a-f-]{36}\\.[a-z0-9]{2,5}";
  if (conv.kind === "client") return (bucket === "media" || bucket === "library") && new RegExp(`^${conv.subAccountId}/chat/${file}$`).test(path);
  return bucket === "library" && new RegExp(`^${conv.agencyId}/comm/${conv.id}/${file}$`).test(path);
}

/** A stored chat file's real type, from its bytes (the name and declared type aren't trusted). Throws when it doesn't match. */
export async function checkChatFileBytes(data: Buffer, name: string, expected: { mime: string; bucket: R2Kind }): Promise<{ mime: string; width: number | null; height: number | null }> {
  if (!data.length) throw new UserFacingError(`${name} didn't arrive. Please send it again.`);
  const media = sniffMedia(data);
  if (media) {
    if (media.mime !== expected.mime) throw new UserFacingError(`${name} isn't the type it says it is.`);
    const max = media.video ? CHAT_FILE_MAX_BYTES : CHAT_IMAGE_MAX_BYTES;
    if (data.length > max) throw new UserFacingError(media.video ? "Videos can be up to 25 MB here." : "Images can be up to 15 MB.");
    if (media.video) return { mime: media.mime, width: null, height: null };
    const { default: sharp } = await import("sharp");
    const meta = await sharp(data, { animated: media.mime === "image/gif", limitInputPixels: 100_000_000 }).metadata().catch(() => null);
    if (!meta?.width) throw new UserFacingError(`${name} isn't a readable image.`);
    return { mime: media.mime, width: meta.width, height: meta.pageHeight ?? meta.height ?? null };
  }
  const doc = sniffLibraryDocument(data, name);
  if (!doc || doc !== expected.mime) throw new UserFacingError(`${name} isn't the type it says it is.`);
  const problem = checkLibraryDocument(data, doc, CHAT_FILE_MAX_BYTES);
  if (problem) throw new UserFacingError(problem);
  return { mime: doc, width: null, height: null };
}

/** A one-time address the browser PUTs one chat file to, with exactly these headers. */
export type ChatUpload = { bucket: R2Kind; path: string; url: string; headers: Record<string, string>; storage: FileStorage };

/**
 * Chat file storage with the server's keys (R2 when it's set up, else Supabase Storage). Used only after the person's
 * own app.comm_can_post (uploads) or their RLS read of the attachment (links).
 */
export function chatFileStore(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch) {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY ?? "";
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  const headers = () => {
    if (!base || !key) throw new UserFacingError("File sharing isn't set up on this server yet.");
    return { apikey: key, authorization: `Bearer ${key}` };
  };
  const cfg = r2Config(env);
  const r2 = cfg ? r2Client(cfg, f) : null;
  const r2For = (storage: FileStorage) => {
    if (storage !== "r2") return null;
    if (!r2) throw new UserFacingError("File storage changed. Please send the file again.");
    return r2;
  };
  return {
    storage: libraryStorage(env),
    async startUpload(bucket: R2Kind, path: string, mime: string): Promise<ChatUpload> {
      if (r2) {
        const h = r2UploadHeaders(mime);
        return { bucket, path, url: await r2.presignPut(bucket, path, h, 3600), headers: h, storage: "r2" };
      }
      const res = await f(`${base}/storage/v1/object/upload/sign/${bucket}/${enc(path)}`, { method: "POST", headers: { ...headers(), "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(15_000) });
      const body = (await res.json().catch(() => null)) as { url?: string } | null;
      if (!res.ok || !body?.url) throw new UserFacingError("The upload couldn't start. Please try again.");
      return { bucket, path, url: `${base}/storage/v1${body.url}`, headers: { "content-type": mime, "x-upsert": "false" }, storage: "supabase" };
    },
    async read(bucket: R2Kind, storage: FileStorage, path: string, max: number): Promise<Buffer | null> {
      const client = r2For(storage);
      if (client) {
        const data = await client.get(bucket, path, max);
        return data ? Buffer.from(data) : null;
      }
      const res = await f(`${base}/storage/v1/object/authenticated/${bucket}/${enc(path)}`, { headers: headers(), signal: AbortSignal.timeout(60_000) });
      if (!res.ok) return (await res.body?.cancel().catch(() => undefined), null);
      if (Number(res.headers.get("content-length") ?? 0) > max) return (await res.body?.cancel().catch(() => undefined), null);
      const data = Buffer.from(await res.arrayBuffer());
      return data.length > max ? null : data;
    },
    async remove(bucket: R2Kind, storage: FileStorage, path: string): Promise<void> {
      try {
        const client = r2For(storage);
        if (client) await client.remove(bucket, [path]);
        else await f(`${base}/storage/v1/object/${bucket}`, { method: "DELETE", headers: { ...headers(), "content-type": "application/json" }, body: JSON.stringify({ prefixes: [path] }), signal: AbortSignal.timeout(15_000) });
      } catch (error) {
        console.error("chat file remove failed", error instanceof Error ? error.message : "error");
      }
    },
    /** Public images and videos of a client chat: their public address. Anything else: a signed link (10 minutes). */
    async link(file: { bucket: R2Kind; storage: FileStorage; path: string; name: string }, opts: { download?: boolean } = {}): Promise<string> {
      if (file.bucket === "media" && !opts.download) return file.storage === "r2" && cfg ? r2PublicUrl(cfg.publicUrl, file.path) : mediaPublicUrl(file.path, base);
      const client = r2For(file.storage);
      if (client) return client.presignGet(file.bucket, file.path, 600, opts.download ? file.name : undefined);
      const res = await f(`${base}/storage/v1/object/sign/${file.bucket}/${enc(file.path)}`, { method: "POST", headers: { ...headers(), "content-type": "application/json" }, body: JSON.stringify({ expiresIn: 600 }), signal: AbortSignal.timeout(15_000) });
      const body = (await res.json().catch(() => null)) as { signedURL?: string } | null;
      if (!res.ok || !body?.signedURL) throw new UserFacingError("Couldn't open that file. Please try again.");
      const url = new URL(`${base}/storage/v1${body.signedURL}`);
      if (opts.download) url.searchParams.set("download", file.name);
      return url.toString();
    },
  };
}
export type ChatFileStore = ReturnType<typeof chatFileStore>;

/** Can this person post in the conversation (checked before an upload address is made). */
export async function canPostInComm(tx: UserTx, conversationId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.comm_can_post(${conversationId}::uuid) as ok`);
  return !!row?.ok;
}

/** The conversation behind a topic, for uploads (null when you can't post there). */
export async function commTopicForUpload(tx: UserTx, topicId: string) {
  const [row] = await tx.execute<{ id: string; kind: CommKind; agency_id: string; sub_account_id: string | null; ok: boolean }>(sql`
    select c.id, c.kind, c.agency_id, c.sub_account_id, app.comm_can_post(c.id) as ok
    from comm_topics t join comm_conversations c on c.id = t.conversation_id where t.id = ${topicId}::uuid and t.archived_at is null`);
  return row?.ok ? { id: row.id, kind: row.kind, agencyId: row.agency_id, subAccountId: row.sub_account_id } : null;
}

export const commUploadedFileInput = z.object({
  bucket: z.enum(["media", "library"]),
  storage: z.enum(["supabase", "r2"]),
  path: z.string().min(1).max(300),
  name: z.string().max(200),
  mime: z.string().max(200),
});
export type CommUploadedFile = z.infer<typeof commUploadedFileInput>;

/**
 * Reads each uploaded file back and checks it by its bytes. Returns them ready for postCommMessage; anything refused is
 * removed again, and so is everything else when one file fails.
 */
export async function finishChatUploads(store: ChatFileStore, conv: { id: string; kind: CommKind; agencyId: string; subAccountId: string | null }, files: CommUploadedFile[]): Promise<CheckedChatFile[]> {
  const out: CheckedChatFile[] = [];
  try {
    for (const f of files) {
      if (!isChatUploadPath(conv, f.bucket, f.path)) throw new UserFacingError("That file isn't one of this chat's uploads.");
      if (conv.kind !== "client" && f.bucket !== "library") throw new UserFacingError("That file isn't one of this chat's uploads.");
      const data = await store.read(f.bucket, f.storage, f.path, CHAT_FILE_MAX_BYTES);
      if (!data) throw new UserFacingError(`${f.name || "A file"} didn't arrive, or is over 25 MB. Please send it again.`);
      const checked = await checkChatFileBytes(data, f.name || "file", { mime: f.mime, bucket: f.bucket });
      if (conv.kind === "client" && (f.bucket === "media") !== /^(image|video)\//.test(checked.mime)) throw new UserFacingError(`${f.name} isn't the type it says it is.`);
      out.push({ bucket: f.bucket, storage: f.storage, path: f.path, name: (f.name || "file").replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(0, 200) || "file", mime: checked.mime, size: data.length, width: checked.width, height: checked.height });
    }
    return out;
  } catch (error) {
    await Promise.all(files.map((f) => (isChatUploadPath(conv, f.bucket, f.path) ? store.remove(f.bucket, f.storage, f.path) : undefined)));
    throw error;
  }
}

/** One attachment, read as the person (RLS): where it's kept, for a link. Null when they can't read it. */
export async function getCommAttachment(tx: UserTx, attachmentId: string) {
  const [row] = await tx.execute<{ bucket: R2Kind; storage: FileStorage; path: string; file_name: string; mime: string; removed: boolean }>(sql`
    select a.bucket, a.storage, a.path, a.file_name, a.mime,
      (a.removed_at is not null or exists (select 1 from media_assets ma where ma.id = a.media_asset_id and ma.deleted_at is not null)) as removed
    from comm_attachments a where a.id = ${attachmentId}::uuid`);
  return row ? { bucket: row.bucket, storage: row.storage, path: row.path, name: row.file_name, mime: row.mime, removed: row.removed } : null;
}

// ── Push (the every-minute tick, withService) ────────────────────────────────────────────────────────────────────

type DueCommPush = { user_id: string; title: string; body: string; link: string | null; tag: string | null; subs: PushSubscriptionKeys[] | null };

/** Sends new chat messages' notifications (app.comm_push_due). Does nothing when push isn't set up. */
export async function runCommPush(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  opts: { fetch?: typeof fetch; limit?: number; deadline?: number } = {},
): Promise<{ notifications: number; sent: number }> {
  if (!pushPublicKey()) return { notifications: 0, sent: 0 };
  const due = [...(await run((tx) => tx.execute<DueCommPush>(sql`select * from app.comm_push_due(${opts.limit ?? 100}::int)`)))];
  let sent = 0;
  const outcomes: { endpoint: string; ok: boolean; gone: boolean }[] = [];
  for (const d of due) {
    if (opts.deadline && Date.now() > opts.deadline) break;
    for (const s of d.subs ?? []) {
      const r = await sendPush(s, { title: d.title, body: d.body, link: d.link, tag: d.tag }, { fetch: opts.fetch }).catch((error) => {
        console.error("chat push failed", error instanceof Error ? error.message : "error");
        return { ok: false, gone: false, status: 0 };
      });
      if (r.ok) sent++;
      outcomes.push({ endpoint: s.endpoint, ok: r.ok, gone: r.gone });
    }
  }
  if (outcomes.length) {
    await run(async (tx) => {
      for (const o of outcomes) await tx.execute(sql`select app.push_sent(${o.endpoint}, ${o.ok}, ${o.gone})`);
    });
  }
  return { notifications: due.length, sent };
}
