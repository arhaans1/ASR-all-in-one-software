/**
 * The Communication Hub (docs/COMM-HUB.md): the agency's Client Hub (one chat per client account, split into topics,
 * with threads), Internal Team, groups the owner makes, DMs between teammates, and the client's own Team Chat.
 * Everything here runs as the signed-in person: reads go through row-level security and every change through an
 * app.comm_* function that checks them first (migration 1454). Chat files are stored by the web app with the server's
 * keys only after app.comm_can_post passed for the person (see the "Files" section and CLAUDE.md).
 */
import { cleanChatFormat, parseChatFormat, shortChatText, type ChatFormat } from "./chat-format";
import { type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { mediaPublicUrl } from "./ai-gen/images";
import { canonicalZone } from "./comm-cards-client";
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_IMAGE_MAX_BYTES,
  COMM_FILES_PER_MESSAGE,
  COMM_MESSAGE_MAX,
  COMM_PAGE_SIZE,
  COMM_QUOTE_MAX,
  type CommClientDm,
  type WorkspaceTeam,
  type CommClientProject,
  COMM_STAGES,
  commStageOf,
  type CommConversation,
  type CommFile,
  type CommGroup,
  type CommKind,
  type CommMessage,
  type CommMessageInfo,
  type CommMyTeam,
  type CommQuote,
  type CommReaction,
  type CommReads,
  type CommSystemEvent,
  type CommPerson,
  type CommRail,
  type CommSearchHit,
  type ChatPlainMime,
  isChatPlainMime,
} from "./comm-hub-client";
import { hasPgCode, UserFacingError } from "./errors";
import { bytesReader, inspectFile, zipNames } from "./file-inspect";
import { extensionOfMime, fileTypeOf, isMacroFile, storedContentType } from "./file-types";
import { listProjects } from "./projects";
import { projectStatusLabel } from "./project-templates";
import { libraryStorage, type FileStorage } from "./file-storage";
import { checkLibraryDocument, sniffLibraryDocument } from "./library";
import { sniffMedia } from "./media-import";
import { deliverPushes, pushEnabled, pushIconsVia, type PushTarget, type PushTransports } from "./push";
import { r2Client, r2Config, r2PublicUrl, r2UploadHeaders, type R2Kind } from "./r2";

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

export * from "./comm-hub-client";

// ── The rail ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Everything the Client Hub's rail shows: Internal Team, your groups, teammates (DMs) and the client accounts the agency
 * manages, its internal workspaces included. The database marks self-managed clients (`self_managed`); they're left out
 * here, so every reader (the page, its live refetch, unread badges, webhooks' client list, MCP) goes without them
 * (docs/COMM-HUB.md "Self-managed accounts").
 */
export async function getCommHubRail(tx: UserTx, agencyId: string): Promise<CommRail> {
  type Raw = CommRail["clients"][number] & { self_managed?: boolean };
  const rail = await call<CommRail>(tx, sql`select app.comm_hub_rail(${agencyId}::uuid) as v`);
  const managed = (list: Raw[]) => list.filter((c) => !c.self_managed).map(({ self_managed: _, ...c }) => c);
  return { ...rail, clients: managed(rail.clients), ...(rail.archived_clients ? { archived_clients: managed(rail.archived_clients) } : {}) };
}

/**
 * The rail with each client's current project (docs/COMM-HUB.md "Projects in the Client Hub"): its stage for the chips,
 * the warning counts and the row. The current project is the client's listed (not archived) project that's furthest
 * from finished (Active, then Launched, Paused, Closed), newest first; an archived client's (the owner's Archived
 * filter) is its newest archived one. Only for the clients on the rail. Projects are read as the person (RLS).
 */
export async function getClientHubRail(tx: UserTx, agencyId: string): Promise<CommRail> {
  const [rail, list] = [await getCommHubRail(tx, agencyId), await listProjects(tx, { agencyId })];
  const order = (status: string) => {
    const stage = commStageOf(status);
    return stage ? COMM_STAGES.findIndex((g) => g.key === stage) : COMM_STAGES.length;
  };
  const projects: Record<string, CommClientProject> = {};
  const counts = new Map<string, number>();
  const archived = new Set((rail.archived_clients ?? []).map((c) => c.sub_account_id));
  const onRail = new Set([...rail.clients.map((c) => c.sub_account_id), ...archived]);
  const listed = list.filter((p) => onRail.has(p.subAccountId) && (p.status !== "archived" || archived.has(p.subAccountId))).sort((a, b) => order(a.status) - order(b.status) || b.createdAt.getTime() - a.createdAt.getTime());
  for (const p of listed) {
    counts.set(p.subAccountId, (counts.get(p.subAccountId) ?? 0) + 1);
    if (projects[p.subAccountId]) continue;
    projects[p.subAccountId] = {
      id: p.id,
      name: p.name,
      status: p.status,
      statusLabel: projectStatusLabel(p.status),
      stage: commStageOf(p.status),
      overdue: p.progress.overdue,
      onboarding: p.progress.stage.key === "onboarding",
      pendingApproval: p.status === "pending_approval" || p.progress.stage.key === "pending_approval",
      count: 0,
    };
  }
  for (const [sub, n] of counts) projects[sub]!.count = n;
  return { ...rail, projects, now: new Date().toISOString() };
}

// ── Conversations ────────────────────────────────────────────────────────────────────────────────────────────────

export function ensureCommClientConversation(tx: UserTx, subAccountId: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_ensure_client_conversation(${subAccountId}::uuid) as v`);
}
/**
 * Whether this account has no chat with its agency (docs/COMM-HUB.md "Self-managed accounts"): a self-managed client
 * account. The same rule as the database's app.comm_agency_chat_off, which every read and post goes through.
 */
export const agencyChatOff = (account: { kind: string; management: string }) => account.kind === "client" && account.management === "self";
export function ensureCommInternalTeam(tx: UserTx, agencyId: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_ensure_internal_team(${agencyId}::uuid) as v`);
}
export function openCommDm(tx: UserTx, agencyId: string, otherUserId: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_open_dm(${agencyId}::uuid, ${otherUserId}::uuid) as v`);
}

/** The DM between you and one person on the other side of a client account (made on first open; private to the two). */
export function openCommClientDm(tx: UserTx, subAccountId: string, otherUserId: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_open_client_dm(${subAccountId}::uuid, ${otherUserId}::uuid) as v`);
}

/** The client's "Messages" list: the agency's team, each with your DM once there is one (the client's people only). */
export async function listCommClientDms(tx: UserTx, subAccountId: string): Promise<CommClientDm[]> {
  return (await call<CommClientDm[] | null>(tx, sql`select app.comm_client_dms(${subAccountId}::uuid) as v`)) ?? [];
}

/** An internal workspace's team (null for a client account, or someone who can't open it). */
export const getWorkspaceTeam = (tx: UserTx, subAccountId: string) => call<WorkspaceTeam | null>(tx, sql`select app.comm_workspace_team(${subAccountId}::uuid) as v`);

/** One conversation with its topics (and your unread count in each) and its people. Null when you can't read it. */
export async function getCommConversation(tx: UserTx, conversationId: string, opts: { includeArchivedTopics?: boolean } = {}): Promise<CommConversation | null> {
  const [c] = await tx.execute<{
    id: string; kind: CommKind; agency_id: string; sub_account_id: string | null; name: string | null; archived: boolean; other: string | null;
    client_name: string | null; internal: boolean | null; time_zone: string | null; muted: boolean; manage: boolean; can_post: boolean; operator: boolean; people: CommPerson[]; reads: CommReads | null;
  }>(sql`
    select c.id, c.kind, c.agency_id, c.sub_account_id, c.name, c.archived_at is not null as archived,
      case when c.kind in ('dm', 'client_dm', 'account_dm') then case when c.dm_user_a = auth.uid() then c.dm_user_b else c.dm_user_a end end as other,
      (select s.name from sub_accounts s where s.id = c.sub_account_id) as client_name,
      (select s.kind = 'internal' from sub_accounts s where s.id = c.sub_account_id) as internal,
      (select s.timezone from sub_accounts s where s.id = c.sub_account_id) as time_zone,
      coalesce((select m.muted from comm_conversation_members m where m.conversation_id = c.id and m.user_id = auth.uid()), false) as muted,
      app.comm_can_manage_topics(c.id) as manage, app.comm_can_post(c.id) as can_post, app.comm_is_operator(c.id) as operator,
      app.comm_people(c.id) as people, app.comm_receipts(c.id) as reads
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
    : c.kind === "account_group" ? (c.name ?? "Channel")
    : (people.find((p) => p.id === c.other)?.name ?? (c.kind === "client_dm" ? "Direct message" : "Teammate"));
  return {
    id: c.id, kind: c.kind, agencyId: c.agency_id, subAccountId: c.sub_account_id, internal: !!c.internal, name, timeZone: canonicalZone(c.time_zone || "Asia/Kolkata"), archived: c.archived, otherUserId: c.other,
    muted: c.muted, canManageTopics: c.manage, canPost: c.can_post, isOperator: c.operator,
    topics: [...topics].map((t) => ({ id: t.id, name: t.name, isDefault: t.is_default, archived: t.archived, position: t.position, unread: t.unread, lastAt: t.last_at })),
    people, reads: c.reads ?? {},
  };
}

/**
 * A client user's unread messages in their account's Team Chat (the sidebar badge, and the badges on its two tabs): the
 * chats with the agency, and My team (RLS: nothing for the agency's team; muted channels don't count).
 */
export async function commClientUnread(tx: UserTx, subAccountId: string): Promise<{ agency: number; team: number }> {
  const [row] = await tx.execute<{ agency: number; team: number }>(sql`
    select count(*) filter (where c.kind in ('client', 'client_dm'))::int as agency, count(*) filter (where c.kind in ('account_group', 'account_dm'))::int as team
    from comm_messages m
    join comm_conversations c on c.id = m.conversation_id and c.kind in ('client', 'client_dm', 'account_group', 'account_dm') and c.sub_account_id = ${subAccountId}::uuid
      and (c.kind <> 'account_group' or (c.archived_at is null
        and not exists (select 1 from comm_conversation_members g where g.conversation_id = c.id and g.user_id = auth.uid() and g.muted)))
    where m.kind = 'user' and m.deleted_at is null and m.author_user_id is distinct from auth.uid()
      and (m.parent_id is null or m.also_in_topic or auth.uid() = any (m.mentions))
      and m.created_at > coalesce((select r.last_read_at from comm_reads r where r.user_id = auth.uid() and r.topic_id = m.topic_id), '-infinity'::timestamptz)`);
  return { agency: row?.agency ?? 0, team: row?.team ?? 0 };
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

type MessageRow = {
  id: string; topic_id: string; parent_id: string | null; kind: "user" | "system"; body: string; body_format: unknown; author_user_id: string | null; author_name: string | null;
  created_at: string; edited_at: string | null; deleted_at: string | null; also_in_topic: boolean; mentions: string[] | null; system_event: CommSystemEvent | null;
  moved_from_name: string | null; reply_count: number; last_reply_at: string | null; reply_authors: string[] | null; files: CommFile[] | null; reactions: CommReaction[] | null;
  reply_to: (Omit<CommQuote, "topicId" | "authorId" | "authorName" | "format"> & { format: unknown; topic_id: string; author_id: string | null; author_name: string | null }) | null;
  placed_at: string; read_before: string[] | null;
};

const messageColumns = sql`
  m.id, m.topic_id, m.parent_id, m.kind, m.body, m.body_format, m.author_user_id,
  (select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) from profiles p where p.id = m.author_user_id) as author_name,
  m.created_at, m.edited_at, m.deleted_at, m.also_in_topic, m.mentions, m.system_event,
  (select t.name from comm_topics t where t.id = m.moved_from_topic_id) as moved_from_name,
  (select count(*)::int from comm_messages r where r.parent_id = m.id and r.deleted_at is null) as reply_count,
  (select max(r.created_at) from comm_messages r where r.parent_id = m.id) as last_reply_at,
  (select array_agg(distinct r.author_user_id) from comm_messages r where r.parent_id = m.id and r.author_user_id is not null) as reply_authors,
  (select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.file_name, 'mime', a.mime, 'size', a.size_bytes, 'width', a.width, 'height', a.height,
     'removed', a.removed_at is not null, 'image', a.mime like 'image/%', 'video', a.mime like 'video/%') order by a.created_at)
   from comm_attachments a where a.message_id = m.id) as files,
  (select jsonb_agg(jsonb_build_object('emoji', x.emoji, 'users', x.users) order by x.at)
   from (select r.emoji, jsonb_agg(r.user_id order by r.created_at) as users, min(r.created_at) as at from comm_reactions r where r.message_id = m.id group by r.emoji) x) as reactions,
  -- The quoted message (RLS: the same chat, so whoever reads this reads it too).
  (select jsonb_build_object('id', q.id, 'topic_id', q.topic_id, 'author_id', q.author_user_id,
     'author_name', (select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) from profiles p where p.id = q.author_user_id),
     'deleted', q.deleted_at is not null,
     -- On one line and short; with formatting, whole, as its positions are in the whole text (shortChatText shortens it).
     'body', case when q.deleted_at is not null then '' when q.body_format is not null then q.body
       else left(regexp_replace(btrim(q.body), '\\s+', ' ', 'g'), ${COMM_QUOTE_MAX}) || case when length(q.body) > ${COMM_QUOTE_MAX} then '…' else '' end end,
     'format', case when q.deleted_at is null then q.body_format end,
     'file', case when q.deleted_at is null then (select jsonb_build_object('name', a.file_name, 'mime', a.mime) from comm_attachments a where a.message_id = q.id order by a.created_at limit 1) end,
     'files', case when q.deleted_at is null then (select count(*) from comm_attachments a where a.message_id = q.id) else 0 end)
   from comm_messages q where q.id = m.reply_to_id) as reply_to,
  coalesce(m.moved_at, m.created_at) as placed_at,
  case when m.moved_at is not null and m.author_user_id = auth.uid() then app.comm_read_before_move(m.id) end as read_before`;

const formatOf = (stored: unknown, body: string): ChatFormat | null => {
  const f = cleanChatFormat(stored, body.length);
  return f.length ? f : null;
};

function toMessage(r: MessageRow, viewer: { isOperator: boolean }): CommMessage {
  return {
    id: r.id, topicId: r.topic_id, parentId: r.parent_id, kind: r.kind, body: r.deleted_at ? "" : r.body, format: r.deleted_at ? null : formatOf(r.body_format, r.body), authorId: r.author_user_id,
    authorName: r.author_name ?? (r.kind === "system" ? "" : "Former member"), createdAt: String(r.created_at), editedAt: r.edited_at ? String(r.edited_at) : null,
    deleted: !!r.deleted_at, alsoInTopic: r.also_in_topic, mentions: r.mentions ?? [], systemEvent: r.system_event,
    // Clients never see operator actions: no "moved from" note and no move lines.
    movedFromName: viewer.isOperator ? r.moved_from_name : null,
    replyCount: r.reply_count, lastReplyAt: r.last_reply_at ? String(r.last_reply_at) : null, replyAuthors: r.reply_authors ?? [],
    files: r.deleted_at ? [] : (r.files ?? []), reactions: r.deleted_at ? [] : (r.reactions ?? []),
    replyTo: r.reply_to && !r.deleted_at
      ? { id: r.reply_to.id, topicId: r.reply_to.topic_id, authorId: r.reply_to.author_id, authorName: r.reply_to.author_name ?? "Former member", ...(r.reply_to.format ? shortChatText({ body: r.reply_to.body, format: formatOf(r.reply_to.format, r.reply_to.body) }, COMM_QUOTE_MAX) : { body: r.reply_to.body, format: null }), deleted: r.reply_to.deleted, file: r.reply_to.file, files: r.reply_to.files }
      : null,
    placedAt: String(r.placed_at), readBefore: r.read_before ?? [],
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
      ${opts.isOperator ? sql`` : sql`and (m.kind = 'user' or m.system_event->>'type' = 'call')`}
      ${opts.before ? sql`and m.created_at < ${opts.before}::timestamptz` : sql``}
    order by m.created_at desc limit ${limit + 1}`);
  const list = [...rows];
  const more = list.length > limit;
  return { messages: list.slice(0, limit).reverse().map((r) => toMessage(r, opts)), more };
}

/**
 * Messages after a time (the live feed's refetch), oldest first. Also returns thread replies, for open threads, and
 * messages moved in or out since then (a moved-out one carries its new topic, so the browser drops it).
 */
export async function listCommMessagesSince(tx: UserTx, topicId: string, since: string, opts: { isOperator: boolean }): Promise<CommMessage[]> {
  const rows = await tx.execute<MessageRow>(sql`
    select ${messageColumns} from comm_messages m
    where ((m.topic_id = ${topicId}::uuid and (m.created_at > ${since}::timestamptz or m.edited_at > ${since}::timestamptz
             or m.deleted_at > ${since}::timestamptz or m.moved_at > ${since}::timestamptz or m.reacted_at > ${since}::timestamptz))
           or (m.moved_from_topic_id = ${topicId}::uuid and m.moved_at > ${since}::timestamptz))
      ${opts.isOperator ? sql`` : sql`and (m.kind = 'user' or m.system_event->>'type' = 'call')`}
    order by m.created_at limit 200`);
  return [...rows].map((r) => toMessage(r, opts));
}

/** One message as the signed-in person reads it (RLS), e.g. straight after sending it. Null when it isn't there for you. */
export async function getCommMessage(tx: UserTx, messageId: string, opts: { isOperator: boolean }): Promise<CommMessage | null> {
  const [r] = await tx.execute<MessageRow>(sql`select ${messageColumns} from comm_messages m where m.id = ${messageId}::uuid`);
  return r ? toMessage(r, opts) : null;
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
  /** The message it quotes, in the same topic (an inline reply, not a thread reply). */
  replyToId: z.uuid().nullish(),
  /** `body` was typed in a message box: its *bold*, _italic_, __underline__ and ~strike~ markers are read (docs/COMM-HUB.md "Formatting"). */
  markers: z.boolean().default(false),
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
  const { body, format } = v.markers ? parseChatFormat(v.body) : { body: v.body, format: null };
  const args = sql`${v.topicId}::uuid, ${body}, ${v.parentId ?? null}::uuid, ${v.alsoInTopic}, ${mentions}::uuid[], ${JSON.stringify(files)}::jsonb, ${v.replyToId ?? null}::uuid`;
  return call<string>(tx, format ? sql`select app.comm_post_formatted(${args}, ${JSON.stringify(format)}::jsonb) as v` : sql`select app.comm_post_message(${args}) as v`);
}

/** Changes your own message. `typed` is as in the edit box, its markers are read. */
export function editCommMessage(tx: UserTx, messageId: string, typed: string): Promise<void> {
  const { body, format } = parseChatFormat(typed);
  return call<void>(tx, sql`select app.comm_edit_formatted(${messageId}::uuid, ${body}, ${format ? JSON.stringify(format) : null}::jsonb) as v`);
}
export function deleteCommMessage(tx: UserTx, messageId: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_delete_message(${messageId}::uuid) as v`);
}
/** Moves a message and its thread to another topic; returns the id of the line left behind. */
export function moveCommMessage(tx: UserTx, messageId: string, toTopicId: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_move_message(${messageId}::uuid, ${toTopicId}::uuid) as v`);
}
/** Who read one of your own messages and when, and who hasn't yet ("Message info"). */
export function getCommMessageInfo(tx: UserTx, messageId: string): Promise<CommMessageInfo> {
  return call<CommMessageInfo>(tx, sql`select app.comm_message_info(${messageId}::uuid) as v`);
}
/** The browser marks topics read itself, through `public.comm_read` (docs/COMM-HUB.md "Called straight from the browser"). */
export function markCommRead(tx: UserTx, topicId: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_mark_read(${topicId}::uuid) as v`);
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

// ── My team (docs/COMM-HUB.md "My team"; migration 1516) ─────────────────────────────────────────────────────────────
// A client account's own channels and direct messages. The database gives them to the account's own people only: every
// function below refuses the agency's team, support visits and "log in as" (42501), whatever page or tool calls it.

/** The My team list, or null for anyone who isn't one of the account's own people, and for everyone on an internal workspace. */
export function getMyTeam(tx: UserTx, subAccountId: string): Promise<CommMyTeam | null> {
  return call<CommMyTeam | null>(tx, sql`select app.comm_my_team(${subAccountId}::uuid) as v`);
}
/** Whether the person has My team here at all: one of the account's own people, signed in as themselves. */
export function hasMyTeam(tx: UserTx, subAccountId: string): Promise<boolean> {
  return call<boolean>(tx, sql`select app.comm_my_team_on(${subAccountId}::uuid) as v`);
}
/** Every channel of the account and who's in it, archived ones too (its owner and admins only). */
export function listMyTeamChannels(tx: UserTx, subAccountId: string): Promise<CommGroup[]> {
  return call<CommGroup[]>(tx, sql`select app.comm_my_team_channels(${subAccountId}::uuid) as v`);
}
export function createMyTeamChannel(tx: UserTx, subAccountId: string, name: string, memberIds: string[]): Promise<string> {
  return call<string>(tx, sql`select app.comm_my_team_create_channel(${subAccountId}::uuid, ${name}, ${`{${memberIds.join(",")}}`}::uuid[]) as v`);
}
export function renameMyTeamChannel(tx: UserTx, channelId: string, name: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_my_team_rename_channel(${channelId}::uuid, ${name}) as v`);
}
export function setMyTeamChannelMembers(tx: UserTx, channelId: string, memberIds: string[]): Promise<void> {
  return call<void>(tx, sql`select app.comm_my_team_set_members(${channelId}::uuid, ${`{${memberIds.join(",")}}`}::uuid[]) as v`);
}
export function archiveMyTeamChannel(tx: UserTx, channelId: string, archived = true): Promise<void> {
  return call<void>(tx, sql`select app.comm_my_team_archive_channel(${channelId}::uuid, ${archived}) as v`);
}
/** The direct messages between you and someone on your account (made on first open). */
export function openMyTeamDm(tx: UserTx, subAccountId: string, otherUserId: string): Promise<string> {
  return call<string>(tx, sql`select app.comm_my_team_open_dm(${subAccountId}::uuid, ${otherUserId}::uuid) as v`);
}
/** Adds or takes back your emoji on a message. */
export function reactToCommMessage(tx: UserTx, messageId: string, emoji: string, on: boolean): Promise<void> {
  return call<void>(tx, sql`select app.comm_react(${messageId}::uuid, ${emoji}, ${on}) as v`);
}

// ── Groups, mute, presence ───────────────────────────────────────────────────────────────────────────────────────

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
/** The chat was hidden, closed or left: no longer "looking at" that topic (online dots only; pushes don't depend on it). */
export function commPresenceLeave(tx: UserTx, topicId: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_presence_leave(${topicId}::uuid) as v`);
}
export function commTyping(tx: UserTx, topicId: string): Promise<void> {
  return call<void>(tx, sql`select app.comm_typing(${topicId}::uuid) as v`);
}

export function searchCommHub(tx: UserTx, agencyId: string, query: string): Promise<CommSearchHit[]> {
  if (query.trim().length < 2) return Promise.resolve([]);
  return call<CommSearchHit[]>(tx, sql`select app.comm_search(${agencyId}::uuid, ${query}) as v`);
}

// ── Files ────────────────────────────────────────────────────────────────────────────────────────────────────────
// Chat files go straight from the browser to storage on a one-time address (the app's server can't take bodies over
// ~4.5 MB). The address is made with the server's keys only after app.comm_can_post passed for the person; on post the
// server reads each file back, checks it by its bytes, and only then attaches it (removing it again if refused). In a
// client's chat the file becomes a Library file of that account ("Chat Uploads / # Topic"); internal chats keep their
// files in the private bucket under the agency's own folder, read only through a short signed link after an RLS read.

/** Where a chat upload goes: a client chat's images and videos to the public "media" bucket, documents, MP3s, text and ZIP files (and every internal file) to "library". */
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

/** Why a CSV, text, ZIP or MP3 file's bytes aren't what its name says, or null. Never a program, nor Office files with macros (also inside a ZIP). */
async function chatPlainFileProblem(data: Buffer, name: string, mime: ChatPlainMime): Promise<string | null> {
  if (data.length > CHAT_FILE_MAX_BYTES) return "Files can be up to 25 MB.";
  const wrong = `${name} isn't the type it says it is.`;
  // The name comes from the browser again on post: a script is text too, so "x.bat" sent as text/plain must not get through.
  if (fileTypeOf(name, mime).mime !== mime) return wrong;
  const reader = bytesReader(data);
  const { problem } = await inspectFile(reader, { ext: extensionOfMime(mime) ?? "", mime });
  if (problem) return problem;
  if (mime === "application/zip") {
    // "PK\x03\x04", or "PK\x05\x06" for an empty ZIP.
    const names = data.subarray(0, 2).toString("latin1") === "PK" ? await zipNames(reader) : null;
    if (!names) return `${name} isn't a readable ZIP file.`;
    return names.some(isMacroFile) ? "That ZIP has Office files with macros in it. Save them without macros and try again." : null;
  }
  if (mime === "audio/mpeg") return isMp3(data) ? null : wrong;
  // Text in any encoding: nothing we know as another kind of file, and no zero bytes unless it's marked as UTF-16 (Excel's "Unicode text").
  const utf16 = (data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff);
  return sniffMedia(data) || sniffLibraryDocument(data, name) || (!utf16 && data.includes(0)) ? wrong : null;
}

/** An ID3 tag, or an MPEG Layer III frame header (after any zero padding). */
function isMp3(data: Buffer): boolean {
  if (data.subarray(0, 3).toString("latin1") === "ID3") return true;
  const at = data.subarray(0, 4096).findIndex((b) => b !== 0);
  if (at < 0 || at + 4 > data.length) return false;
  const [a, b, c] = [data[at]!, data[at + 1]!, data[at + 2]!];
  const sync = a === 0xff && (b & 0xe0) === 0xe0;
  return sync && (b & 0x18) !== 0x08 && (b & 0x06) === 0x02 && (c & 0xf0) !== 0xf0 && (c & 0x0c) !== 0x0c;
}

/** A stored chat file's real type, from its bytes (the name and declared type aren't trusted). Throws when it doesn't match. */
export async function checkChatFileBytes(data: Buffer, name: string, expected: { mime: string; bucket: R2Kind }): Promise<{ mime: string; width: number | null; height: number | null }> {
  if (!data.length) throw new UserFacingError(`${name} didn't arrive. Please send it again.`);
  if (isChatPlainMime(expected.mime)) {
    const problem = await chatPlainFileProblem(data, name, expected.mime);
    if (problem) throw new UserFacingError(problem);
    return { mime: expected.mime, width: null, height: null };
  }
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
  // E2E_FORM_FILES_KEY: the e2e run's fake Storage only (apps/e2e/servers/env.ts), as in form-files.ts.
  const key = env.SUPABASE_SECRET_KEY || env.E2E_FORM_FILES_KEY || "";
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
      // CSV, text and ZIP files are kept as plain bytes, like the Library's, so no browser opens them in place.
      const type = isChatPlainMime(mime) ? storedContentType(mime) : mime;
      if (r2) {
        const h = r2UploadHeaders(type);
        return { bucket, path, url: await r2.presignPut(bucket, path, h, 3600), headers: h, storage: "r2" };
      }
      const res = await f(`${base}/storage/v1/object/upload/sign/${bucket}/${enc(path)}`, { method: "POST", headers: { ...headers(), "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(15_000) });
      const body = (await res.json().catch(() => null)) as { url?: string } | null;
      if (!res.ok || !body?.url) throw new UserFacingError("The upload couldn't start. Please try again.");
      return { bucket, path, url: `${base}/storage/v1${body.url}`, headers: { "content-type": type, "x-upsert": "false" }, storage: "supabase" };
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
      // The name it's kept and downloaded under, cleaned first so the check sees the same one.
      const name = (f.name || "file").replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(0, 200) || "file";
      const checked = await checkChatFileBytes(data, name, { mime: f.mime, bucket: f.bucket });
      if (conv.kind === "client" && (f.bucket === "media") !== /^(image|video)\//.test(checked.mime)) throw new UserFacingError(`${f.name} isn't the type it says it is.`);
      out.push({ bucket: f.bucket, storage: f.storage, path: f.path, name, mime: checked.mime, size: data.length, width: checked.width, height: checked.height });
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

// ── Push (withService: right after a post, and the every-minute tick as the fallback) ────────────────────────────────

type DueCommPush = { kind: string; user_id: string; title: string; body: string; link: string | null; tag: string | null; topic_id: string | null; subs: PushTarget[] | null };
type ServiceRun = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/**
 * Chat and DM pushes go out with high urgency, so a phone in Doze (Android) or in the background (iOS) wakes up and shows
 * them at once, like calls. They go to every device of everyone the message is for (mutes and thread rules apply in
 * app.comm_push_rows); the topic rides along so the one device already showing it can skip it (public/sw.js).
 */
export const COMM_PUSH_OPTIONS = { ttl: 86_400, urgency: "high" } as const;

async function deliverCommPush(run: ServiceRun, due: DueCommPush[], opts: PushTransports & { deadline?: number }): Promise<number> {
  const iconOf = due.length ? await pushIconsVia(run, due.map((d) => d.link)) : () => null;
  const jobs = due.map((d) => ({
    subs: d.subs,
    message: { title: d.title, body: d.body, link: d.link, tag: d.tag, topic: d.topic_id, icon: iconOf(d.link), category: d.kind === "announcement" ? ("announcement" as const) : ("message" as const) },
    ...COMM_PUSH_OPTIONS,
  }));
  return (await deliverPushes(run, jobs, opts)).sent;
}

/**
 * Sends one new message's notifications right after it was posted (app.comm_push_claim). `run` is withService; call it
 * only after the person's own post went through, e.g. in after() once the response is on its way. Never throws (push
 * is a bonus): anything it doesn't send, the tick's runCommPush still does, and a message is only ever sent once.
 */
export async function sendCommMessagePush(run: ServiceRun, messageId: string, opts: PushTransports = {}): Promise<{ notifications: number; sent: number }> {
  if (!pushEnabled()) return { notifications: 0, sent: 0 };
  try {
    const due = [...(await run((tx) => tx.execute<DueCommPush>(sql`select * from app.comm_push_claim(${messageId}::uuid)`)))];
    return { notifications: due.length, sent: await deliverCommPush(run, due, opts) };
  } catch (error) {
    console.error("chat push failed", error instanceof Error ? error.message : "error");
    return { notifications: 0, sent: 0 };
  }
}

/** The every-minute tick's fallback: new messages nothing has sent yet (app.comm_push_due). Does nothing when push isn't set up. */
export async function runCommPush(run: ServiceRun, opts: PushTransports & { limit?: number; deadline?: number } = {}): Promise<{ notifications: number; sent: number }> {
  if (!pushEnabled()) return { notifications: 0, sent: 0 };
  const due = [...(await run((tx) => tx.execute<DueCommPush>(sql`select * from app.comm_push_due(${opts.limit ?? 100}::int)`)))];
  return { notifications: due.length, sent: await deliverCommPush(run, due, opts) };
}
