/**
 * The Communication Hub's types and pure helpers (docs/COMM-HUB.md), safe for the browser: the chat's components
 * import this; the server's reads and writes are in comm-hub.ts.
 */
import { shortChatText, type ChatFormat } from "./chat-format";
import { fileTypeOf } from "./file-types";
import { LIBRARY_DOC_MIMES, libraryDocMime } from "./library-client";

/**
 * `client_dm`: one person on the agency's team and one of the client's people, private to the two. `account_group` and
 * `account_dm`: a client account's own channels and direct messages (Team Chat's "My team"), which the agency never sees.
 */
export type CommKind = "client" | "internal_team" | "internal_group" | "dm" | "client_dm" | "account_group" | "account_dm";
/** The account's own private chats (docs/COMM-HUB.md "My team"). */
export const isMyTeamKind = (kind: CommKind) => kind === "account_group" || kind === "account_dm";
/** One-to-one chats of people on the same team: no topics on screen. */
export const isTeamDmKind = (kind: CommKind) => kind === "dm" || kind === "account_dm";

/** Messages are loaded this many at a time (older ones on "Load earlier"). */
export const COMM_PAGE_SIZE = 50;
export const COMM_MESSAGE_MAX = 5000;
export const COMM_FILES_PER_MESSAGE = 10;

export type CommLast = { body: string; at: string; author: string | null; topic: string | null; files: number; deleted: boolean } | null;
export type CommSummary = { last: CommLast; unread: number; last_message_at: string | null; conversation_id: string | null };
export type CommRail = {
  me: string;
  /**
   * An agency-wide member: Internal Team, groups and teammates. False for the agency's team assigned to some clients
   * only (docs/COMM-HUB.md "Who sees which clients"): they get those clients and nothing else (team is null).
   */
  agency_wide: boolean;
  can_manage_groups: boolean;
  team: (CommSummary & { members: number }) | null;
  groups: (CommSummary & { name: string; members: number })[];
  teammates: (CommSummary & { user_id: string; name: string; online: boolean })[];
  clients: (CommSummary & { sub_account_id: string; name: string; mine: boolean; })[];
  /** The caller's direct messages with clients' people (only those that exist). */
  client_dms: (CommSummary & { sub_account_id: string; client_name: string; user_id: string; name: string; online: boolean })[];
  /** The agency's owner: archives projects and gets `archived_clients` (docs/COMM-HUB.md "Archived clients"). */
  can_archive?: boolean;
  /** Clients whose projects are all archived: for the agency's owner only (empty for everyone else), never in `clients`. */
  archived_clients?: CommRail["clients"];
  /** Each client account's current project (getClientHubRail), by client account id: its stage on the client list. */
  projects?: Record<string, CommClientProject>;
  /** When the server read it (getClientHubRail): the list keeps the newest copy, never an older cached page's. */
  now?: string;
};

/** The stage chips on the Client Hub's client list, the same groups as the old Projects page. */
export const COMM_STAGES = [
  { key: "active", label: "Active", statuses: ["onboarding", "in_progress", "pending_approval", "ready_to_launch"] },
  { key: "launched", label: "Launched", statuses: ["launched"] },
  { key: "paused", label: "Paused", statuses: ["on_hold"] },
  { key: "closed", label: "Closed", statuses: ["closed"] },
] as const;
export type CommStage = (typeof COMM_STAGES)[number]["key"];
/** The warning counts under the chips (Active and Launched projects only, like the old Projects page's tiles). */
export const COMM_WARNINGS = [
  { key: "onboarding", label: "In onboarding" },
  { key: "pending_approval", label: "Pending client approval" },
  { key: "overdue", label: "Overdue" },
] as const;
export type CommWarning = (typeof COMM_WARNINGS)[number]["key"];

/** A client account's current project as its row and the chips show it. */
export type CommClientProject = {
  id: string;
  name: string;
  status: string;
  /** "Onboarding", "In progress", "Launched", "On hold"… */
  statusLabel: string;
  stage: CommStage | null;
  overdue: boolean;
  onboarding: boolean;
  pendingApproval: boolean;
  /** How many listed (not archived) projects the client has; for an archived client, its archived ones. */
  count: number;
};

export const commStageOf = (status: string): CommStage | null => COMM_STAGES.find((g) => (g.statuses as readonly string[]).includes(status))?.key ?? null;

/** Which warning counts a project is in (only while it's Active or Launched). */
export function commWarningsOf(p: CommClientProject | undefined): CommWarning[] {
  if (!p || (p.stage !== "active" && p.stage !== "launched")) return [];
  return [...(p.onboarding ? (["onboarding"] as const) : []), ...(p.pendingApproval ? (["pending_approval"] as const) : []), ...(p.overdue ? (["overdue"] as const) : [])];
}

/** How many clients are at each stage and in each warning count. */
export function commStageCounts(clients: CommRail["clients"], projects: CommRail["projects"] = {}) {
  const stages = Object.fromEntries(COMM_STAGES.map((g) => [g.key, 0])) as Record<CommStage, number>;
  const warnings = Object.fromEntries(COMM_WARNINGS.map((w) => [w.key, 0])) as Record<CommWarning, number>;
  for (const c of clients) {
    const p = projects[c.sub_account_id];
    if (p?.stage) stages[p.stage] += 1;
    for (const w of commWarningsOf(p)) warnings[w] += 1;
  }
  return { stages, warnings };
}

/** A client's "Messages" list: everyone on the agency's team they can message, with the DM once there is one. */
export type CommClientDm = CommSummary & { user_id: string; name: string; manager: boolean; online: boolean; /** On an internal workspace: their role there (null: not on its team). */ role?: string | null };

/** An internal workspace's "My Team" (docs/COMM-HUB.md "Internal workspaces"): the people added to it. `on`: this person can message and call them. */
export type WorkspaceTeam = { on: boolean; people: { id: string; name: string; role: string; online: boolean; last_seen_at?: string | null; busy: boolean }[] };

export type CommRailFilter = "all" | "mine" | "unread" | "archived" | CommStage | CommWarning;
/**
 * What the client list opens on, and goes back to when the chosen chip is tapped again: Active. All when no client has a
 * stage (no projects yet, or the person can't see projects), where Active would hide everyone.
 */
export const commDefaultFilter = (rail: Pick<CommRail, "clients" | "projects">): CommRailFilter => (rail.clients.length && !rail.clients.some((c) => rail.projects?.[c.sub_account_id]?.stage) ? "all" : "active");

/**
 * The client rows for a filter (a stage chip, a warning count, Unread, or the ones where you're the Account Manager) and
 * the rail's search box (names only; messages are searched separately). "archived" is for `archived_clients`, which are
 * never in the other lists: it only searches.
 */
export function filterCommClients(clients: CommRail["clients"], filter: CommRailFilter, query = "", projects: CommRail["projects"] = {}): CommRail["clients"] {
  const q = query.trim().toLowerCase();
  const keep = (c: CommRail["clients"][number]) => {
    const p = projects[c.sub_account_id];
    if (filter === "all" || filter === "archived") return true;
    if (filter === "mine") return c.mine;
    if (filter === "unread") return c.unread > 0;
    if (COMM_STAGES.some((g) => g.key === filter)) return p?.stage === filter;
    return commWarningsOf(p).includes(filter as CommWarning);
  };
  return clients.filter((c) => keep(c) && (!q || c.name.toLowerCase().includes(q)));
}

/**
 * The "Client messages" rows (DMs with clients' people) for the same filter: a stage or warning shows the DMs of the
 * clients it lists, Unread the unread ones. Archived clients' DMs aren't on the rail, so Archived has none.
 */
export function filterCommClientDms(rail: Pick<CommRail, "clients" | "client_dms" | "projects">, filter: CommRailFilter): CommRail["client_dms"] {
  const dms = rail.client_dms ?? [];
  if (filter === "all") return dms;
  if (filter === "archived") return [];
  if (filter === "unread") return dms.filter((d) => d.unread > 0);
  const shown = new Set(filterCommClients(rail.clients, filter, "", rail.projects).map((c) => c.sub_account_id));
  return dms.filter((d) => shown.has(d.sub_account_id));
}

/**
 * The filter to be on once a client is open (a deep link, a search result, a push), so its row is on the list: the
 * current one when it lists the client, else the client's own stage, Archived for an archived one, or All when it has
 * no project. Unread stays: the list keeps the open chat there after it's read.
 */
export function commRailFilterFor(rail: Pick<CommRail, "clients" | "archived_clients" | "projects">, subAccountId: string | null, current: CommRailFilter): CommRailFilter {
  if (!subAccountId) return current;
  if (rail.archived_clients?.some((c) => c.sub_account_id === subAccountId)) return "archived";
  const client = rail.clients.filter((c) => c.sub_account_id === subAccountId);
  if (!client.length || current === "unread") return current;
  if (current !== "archived" && filterCommClients(client, current, "", rail.projects).length) return current;
  return rail.projects?.[subAccountId]?.stage ?? "all";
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
  if (!rail.team) return rows;
  return [{ kind: "internal" as const, key: "internal", name: "Internal Team", unread: rail.team.unread, at: rail.team.last_message_at, last: rail.team.last } as Row, ...rows];
}

/**
 * The rail to show when another copy arrives (a refetch, or the page's own after a navigation): the newer one by its
 * server time, so going Back to a cached page never brings old unread counts back. The same copy again keeps what's
 * on screen (it may already show a chat as read).
 */
export function newerCommRail(cur: CommRail, next: CommRail): CommRail {
  return cur.now && next.now && next.now <= cur.now ? cur : next;
}

/**
 * The rail right after opening a topic of a conversation (docs/COMM-HUB.md "Rail, unread and search"): its unread
 * count drops to what's left in its other topics (`left`) at once, before the server's next copy says the same.
 */
export function commRailRead(rail: CommRail, conversationId: string, left: number): CommRail {
  const cut = <T extends CommSummary>(row: T): T => (row.conversation_id === conversationId && row.unread > left ? { ...row, unread: Math.max(0, left) } : row);
  const touched = [rail.team, ...rail.groups, ...rail.teammates, ...rail.clients, ...(rail.archived_clients ?? []), ...(rail.client_dms ?? [])].some((r) => r?.conversation_id === conversationId && r.unread > left);
  if (!touched) return rail;
  return {
    ...rail,
    team: rail.team ? cut(rail.team) : rail.team,
    groups: rail.groups.map(cut),
    teammates: rail.teammates.map(cut),
    clients: rail.clients.map(cut),
    ...(rail.archived_clients ? { archived_clients: rail.archived_clients.map(cut) } : {}),
    client_dms: (rail.client_dms ?? []).map(cut),
  };
}

export type CommTopic = { id: string; name: string; isDefault: boolean; archived: boolean; position: number; unread: number; lastAt: string | null };
export type CommPerson = { id: string; name: string; /** `account`: the account's own people, in My team and on an internal workspace. */ side: "agency" | "client" | "account" | "former"; current: boolean; manager: boolean; label: string | null; online: boolean; /** On an internal workspace: also on the agency's team (tickets can go to them). */ team?: boolean; /** Their last heartbeat (null: they never opened the chats). */ last_seen_at?: string | null; /** Since when they're in the chat (null in one-to-one chats). */ since?: string | null };
/** Everyone's read marker in a chat: by topic, then by person. */
export type CommReads = Record<string, Record<string, string>>;
export type CommConversation = {
  id: string;
  kind: CommKind;
  agencyId: string;
  subAccountId: string | null;
  /** The agency's own workspace (`sub_accounts.kind` internal): one team, no client side. */
  internal: boolean;
  name: string;
  /** The client account's time zone (Asia/Kolkata for the team's own chats): times on cards and in dialogs use it. */
  timeZone: string;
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
  /** Who has read each topic up to when (the ticks on your own messages). */
  reads: CommReads;
};

/** Pick the topic to show: the asked one when it's in this conversation, else General. */
export function pickCommTopic(conv: Pick<CommConversation, "topics">, topicId?: string | null): CommTopic | null {
  return conv.topics.find((t) => t.id === topicId) ?? conv.topics.find((t) => t.isDefault) ?? conv.topics[0] ?? null;
}

export type CommFile = { id: string; name: string; mime: string; size: number; width: number | null; height: number | null; removed: boolean; image: boolean; video: boolean };
/** One emoji on a message and who added it. */
export type CommReaction = { emoji: string; users: string[] };
/** The emojis offered on a message. */
export const COMM_REACTIONS = ["👍", "❤️", "😂", "🎉", "🙏", "👀", "✅", "🔥"] as const;
/** The reactions after this person adds (or takes back) an emoji, before the server's copy arrives. */
export function withReaction(list: CommReaction[], emoji: string, userId: string, on: boolean): CommReaction[] {
  const found = list.some((r) => r.emoji === emoji);
  if (on && !found) return [...list, { emoji, users: [userId] }];
  return list
    .map((r) => (r.emoji !== emoji ? r : { ...r, users: on ? [...new Set([...r.users, userId])] : r.users.filter((u) => u !== userId) }))
    .filter((r) => r.users.length > 0);
}
export type CommMovedEvent = { type: "moved"; by: string; by_name: string; from_topic: string; from_name: string; to_topic: string; to_name: string; message_id: string };
/** A finished call's line in # General (docs/COMM-HUB.md "Calls, callbacks and voice notes"). */
export type CommCallEvent = {
  type: "call";
  call_id: string;
  status: "declined" | "missed" | "cancelled" | "ended" | "failed";
  end_reason: string | null;
  /** internal: a 1:1 team call, in the two's direct messages. */
  direction: "to_agency" | "to_client" | "internal";
  caller: string;
  caller_name: string;
  callee: string;
  callee_name: string;
  duration_s: number | null;
  /** With the voice Account Manager (docs/VOICE-AGENT.md): its side's id is the call's own. */
  agent?: boolean;
};
export type CommSystemEvent = CommMovedEvent | CommCallEvent;
/** The start of a quoted message, as the bubble shows it. */
export type CommQuote = { id: string; topicId: string; authorId: string | null; authorName: string; body: string; /** Where `body` is formatted (null: plain). */ format: ChatFormat | null; deleted: boolean; /** Its first file, when it has any. */ file: { name: string; mime: string } | null; files: number };
export type CommMessage = {
  id: string;
  topicId: string;
  parentId: string | null;
  kind: "user" | "system";
  /** Plain text: its formatting is in `format` (docs/COMM-HUB.md "Formatting"). */
  body: string;
  format: ChatFormat | null;
  authorId: string | null;
  authorName: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  alsoInTopic: boolean;
  mentions: string[];
  systemEvent: CommSystemEvent | null;
  /** Moved here from another topic (operators see where from). */
  movedFromName: string | null;
  replyCount: number;
  lastReplyAt: string | null;
  replyAuthors: string[];
  files: CommFile[];
  /** The message it quotes (an inline reply, not a thread reply). */
  replyTo: CommQuote | null;
  /** When it came to this topic: when it was sent, or moved here. Read markers from then on count as read. */
  placedAt: string;
  /** Who had read it in its old topic, before it was moved. */
  readBefore: string[];
  /** Emojis on it, in the order they were first added. */
  reactions: CommReaction[];
  /** Only in the browser: the person's own message while it's being sent (no server copy yet). */
  pending?: boolean;
  /** Only in the browser, with `pending`: how many files are still uploading. */
  pendingFiles?: number;
};

// ── Online, last seen and ticks (docs/COMM-HUB.md "Online and last seen", "Ticks and message info") ─────────────────────

/** How often an open, visible chat says "I'm here", and how long that counts as online. */
export const COMM_BEAT_MS = 60_000;
export const COMM_ONLINE_MS = 90_000;
export const commOnline = (lastSeenAt: string | null | undefined, now = Date.now()) => !!lastSeenAt && now - Date.parse(lastSeenAt) < COMM_ONLINE_MS;

const dayIn = (at: Date, timeZone?: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
/** "today at 2:15 pm", "yesterday at 9:05 am", "Dec 25 at 6:40 pm", "Dec 25, 2025 at 6:40 pm", in the reader's own time. */
export function commMoment(iso: string, opts: { now?: number; timeZone?: string } = {}): string {
  const { now = Date.now(), timeZone } = opts;
  const at = new Date(iso);
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }).format(at).replace(/\s?([AP]M)$/, (_, m: string) => ` ${m.toLowerCase()}`);
  const day = dayIn(at, timeZone);
  if (day === dayIn(new Date(now), timeZone)) return `today at ${time}`;
  // Noon of today, a day back: the day before also when the clocks change.
  const noon = Date.parse(`${dayIn(new Date(now), timeZone)}T12:00:00Z`);
  if (day === new Date(noon - 86_400_000).toISOString().slice(0, 10)) return `yesterday at ${time}`;
  const sameYear = day.slice(0, 4) === dayIn(new Date(now), timeZone).slice(0, 4);
  return `${new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }).format(at)} at ${time}`;
}
/** "Online", "Last seen today at 2:15 pm", or "Not seen yet" for someone who never opened the chats. */
export function commSeenLabel(lastSeenAt: string | null | undefined, opts: { now?: number; timeZone?: string } = {}): string {
  if (!lastSeenAt) return "Not seen yet";
  return commOnline(lastSeenAt, opts.now) ? "Online" : `Last seen ${commMoment(lastSeenAt, opts)}`;
}

/** One grey tick, two grey ticks, two blue ticks. */
export type CommTick = "sent" | "delivered" | "read";
type TickMessage = Pick<CommMessage, "topicId" | "createdAt" | "placedAt" | "readBefore" | "authorId">;
const reached = (marker: string | null | undefined, at: string) => !!marker && Date.parse(marker) >= Date.parse(at);
export const commReadBy = (m: TickMessage, userId: string, reads: CommReads) => m.readBefore.includes(userId) || reached(reads[m.topicId]?.[userId], m.placedAt);
/**
 * Where "unread messages" goes when a topic is opened: the first message by someone else after the person's last read
 * mark, and how many there are. None on a first visit (no mark): everything would be unread.
 */
export function firstUnread(messages: Pick<CommMessage, "id" | "kind" | "authorId" | "createdAt" | "deleted">[], me: string, readAt: string | null | undefined): { id: string; count: number } | null {
  if (!readAt) return null;
  const unread = messages.filter((m) => m.kind === "user" && !m.deleted && m.authorId !== me && !reached(readAt, m.createdAt));
  return unread[0] ? { id: unread[0].id, count: unread.length } : null;
}
/**
 * The ticks on your own message: read once everyone else in the chat has read it (the other person in a DM), delivered
 * once it reached all of them (they had the chats open since it was sent). People who joined later don't hold it back.
 */
export function commTick(m: TickMessage, people: CommPerson[], reads: CommReads): CommTick {
  const all = people.filter((p) => p.current && p.id !== m.authorId);
  const then = all.filter((p) => !p.since || reached(m.createdAt, p.since));
  const others = then.length ? then : all;
  if (!others.length) return "sent";
  const read = others.map((p) => commReadBy(m, p.id, reads));
  if (read.every(Boolean)) return "read";
  return others.every((p, i) => read[i] || reached(p.last_seen_at, m.createdAt)) ? "delivered" : "sent";
}

/** A live `receipt` ping: someone read a topic, or was seen while a message was on its way. */
export type CommReceipt = { user_id: string; topic_id?: string; read_at?: string; seen_at?: string };
/** The conversation after a receipt; markers only move forward. */
export function withReceipt<T extends Pick<CommConversation, "people" | "reads">>(conv: T, r: CommReceipt): T {
  const at = r.read_at ?? r.seen_at;
  if (!at || Number.isNaN(Date.parse(at)) || !conv.people.some((p) => p.id === r.user_id)) return conv;
  const people = conv.people.map((p) => (p.id === r.user_id && !reached(p.last_seen_at, at) ? { ...p, last_seen_at: at, online: commOnline(at) } : p));
  if (!r.read_at || !r.topic_id || reached(conv.reads[r.topic_id]?.[r.user_id], r.read_at)) return { ...conv, people };
  return { ...conv, people, reads: { ...conv.reads, [r.topic_id]: { ...conv.reads[r.topic_id], [r.user_id]: r.read_at } } };
}

/** What the heartbeat answers for the open chat: when the others were last seen, by the server's clock. */
export type CommSeen = { now: string; seen: Record<string, string> };
export const withSeen = <T extends Pick<CommConversation, "people" | "reads">>(conv: T, s: CommSeen): T =>
  Object.entries(s.seen).reduce((c, [user_id, seen_at]) => withReceipt(c, { user_id, seen_at }), conv);

/** A fresh copy of the conversation from the server; a marker a receipt already moved further (while it was being read) stays. */
export function newerReceipts(cur: CommConversation, next: CommConversation): CommConversation {
  if (cur.id !== next.id) return next;
  const reads: CommReads = { ...next.reads };
  for (const [topic, people] of Object.entries(cur.reads)) {
    for (const [user, at] of Object.entries(people)) if (!reached(reads[topic]?.[user], at)) reads[topic] = { ...reads[topic], [user]: at };
  }
  const seen = new Map(cur.people.map((p) => [p.id, p.last_seen_at]));
  return { ...next, reads, people: next.people.map((p) => (seen.get(p.id) && !reached(p.last_seen_at, seen.get(p.id)!) ? { ...p, last_seen_at: seen.get(p.id), online: commOnline(seen.get(p.id)) } : p)) };
}

/** "Message info": who read your message and when (`read_at` null: read, but from before times were kept). */
export type CommMessageInfo = { sent_at: string; people: { id: string; name: string; label: string | null; read: boolean; read_at: string | null; delivered: boolean }[] };

export const COMM_QUOTE_MAX = 160;
/** The quote a reply to this message shows. */
export function commQuoteOf(m: CommMessage): CommQuote {
  const f = m.files[0];
  const text = m.deleted ? { body: "", format: null } : shortChatText(m, COMM_QUOTE_MAX);
  return { id: m.id, topicId: m.topicId, authorId: m.authorId, authorName: m.authorName, ...text, deleted: m.deleted, file: f && !m.deleted ? { name: f.name, mime: f.mime } : null, files: m.deleted ? 0 : m.files.length };
}
/** What a quote says: its text, else what its file is. */
export function commQuoteLabel(q: CommQuote): string {
  if (q.deleted) return "This message was deleted.";
  if (q.body) return q.body;
  if (!q.file) return "Message";
  if (q.files > 1) return `${q.files} files`;
  return q.file.mime.startsWith("image/") ? "Photo" : isVoiceNoteMime(q.file.mime) ? "Voice note" : q.file.mime.startsWith("video/") ? "Video" : q.file.name;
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

/** Team Chat's "My team" list (docs/COMM-HUB.md "My team"): the person's channels and everyone else on the account. */
export type CommMyTeam = {
  me: string;
  /** The account's owner and admins: they make and manage channels. */
  can_manage: boolean;
  channels: (CommSummary & { conversation_id: string; name: string; members: number; muted: boolean; on_huddle: number })[];
  teammates: (CommSummary & { user_id: string; name: string; role: string; online: boolean })[];
};
/** Where My team opens: its list, a channel, or the direct messages with someone. */
export function myTeamHref(subAccountId: string, open: { channel?: string; user?: string } = {}) {
  const p = new URLSearchParams({ tab: "team" });
  if (open.channel) p.set("channel", open.channel);
  else if (open.user) p.set("with", open.user);
  return `/s/${subAccountId}/team-chat?${p.toString()}`;
}

export type CommGroup = { id: string; name: string; archived: boolean; created_at: string; members: string[]; is_member: boolean };

export type CommSearchHit = {
  message_id: string; conversation_id: string; kind: CommKind; sub_account_id: string | null; name: string; other_user: string | null;
  topic_id: string; topic: string; thread: string | null; snippet: string; author: string; at: string;
};

/** Where a conversation opens in the agency's Client Hub (URL search params). */
export function commHubHref(agencyId: string, c: { kind: CommKind; id: string; subAccountId?: string | null; otherUserId?: string | null }, extra: { topic?: string | null; thread?: string | null; tab?: string | null } = {}) {
  const p = new URLSearchParams();
  if (c.kind === "client" && c.subAccountId) p.set("c", c.subAccountId);
  else if (c.kind === "internal_team") p.set("team", "internal");
  else if (c.kind === "internal_group") p.set("team", `group:${c.id}`);
  else if (c.kind === "dm" && c.otherUserId) p.set("team", `dm:${c.otherUserId}`);
  else if (c.kind === "client_dm" && c.subAccountId && c.otherUserId) {
    p.set("c", c.subAccountId);
    p.set("dm", c.otherUserId);
  }
  if (extra.tab && extra.tab !== "chat") p.set("tab", extra.tab);
  if (extra.topic) p.set("topic", extra.topic);
  if (extra.thread) p.set("thread", extra.thread);
  return `/agency/${agencyId}/chat?${p.toString()}`;
}

const MB = 1024 * 1024;
export const CHAT_IMAGE_MAX_BYTES = 15 * MB;
export const CHAT_FILE_MAX_BYTES = 25 * MB;
const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const VIDEO_EXT: Record<string, string> = { "video/mp4": "mp4", "video/quicktime": "mov" };
/**
 * What a chat takes besides images, videos and the Library's documents (LIBRARY_DOC_MIMES, which forms and assignments
 * share, so these stay apart): by extension, since browsers and Windows name CSV and ZIP files' types differently.
 */
const PLAIN_EXT = { csv: "text/csv", txt: "text/plain", zip: "application/zip", mp3: "audio/mpeg" } as const;
export type ChatPlainMime = (typeof PLAIN_EXT)[keyof typeof PLAIN_EXT];
export const isChatPlainMime = (mime: string): mime is ChatPlainMime => (Object.values(PLAIN_EXT) as string[]).includes(mime);
/** Voice notes are WebM, MP4 or Ogg recordings (comm-calls); an MP3 is always a file someone attached. */
export const isVoiceNoteMime = (mime: string) => mime.startsWith("audio/") && mime !== PLAIN_EXT.mp3;
/** The types a chat takes, for the paperclip's tooltip and the message when a file is refused. */
export const CHAT_TYPES_TEXT = "images (PNG, JPEG, WebP, GIF), MP4 or MOV videos, MP3 audio, PDF, Word, Excel and PowerPoint files, CSV, TXT or ZIP files";
export const CHAT_ACCEPT = [
  ...Object.keys(IMAGE_EXT), ...Object.keys(VIDEO_EXT), ".pdf", ".docx", ".pptx", ".ppt", ".xlsx",
  // The types too: some phones' pickers don't know the extensions.
  ...Object.entries(PLAIN_EXT).flatMap(([ext, mime]) => [`.${ext}`, mime]), "application/x-zip-compressed",
].join(",");

/** What a chat file the browser offers will be, or why it can't be sent. */
export function chatFileType(file: { name: string; type: string; size: number }): { mime: string; ext: string; kind: "image" | "video" | "doc" } | { problem: string } {
  if (!file.size) return { problem: `${file.name || "That file"} is empty.` };
  // The name decides (a CSV comes as application/vnd.ms-excel or text/plain); the type only for a name without an extension.
  const plain = fileTypeOf(file.name, file.type);
  if (isChatPlainMime(plain.mime)) return file.size > CHAT_FILE_MAX_BYTES ? { problem: "Files can be up to 25 MB." } : { mime: plain.mime, ext: plain.ext, kind: "doc" };
  if (IMAGE_EXT[file.type]) {
    return file.size > CHAT_IMAGE_MAX_BYTES ? { problem: "Images can be up to 15 MB." } : { mime: file.type, ext: IMAGE_EXT[file.type]!, kind: "image" };
  }
  if (VIDEO_EXT[file.type]) {
    return file.size > CHAT_FILE_MAX_BYTES ? { problem: "Videos can be up to 25 MB here. Share bigger ones from the Library." } : { mime: file.type, ext: VIDEO_EXT[file.type]!, kind: "video" };
  }
  const doc = libraryDocMime(file.name, file.type);
  if (doc) return file.size > CHAT_FILE_MAX_BYTES ? { problem: "Files can be up to 25 MB." } : { mime: doc, ext: LIBRARY_DOC_MIMES[doc].ext, kind: "doc" };
  return { problem: `You can send ${CHAT_TYPES_TEXT}.` };
}
