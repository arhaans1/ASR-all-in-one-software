/**
 * The Communication Hub's types and pure helpers (docs/COMM-HUB.md), safe for the browser: the chat's components
 * import this; the server's reads and writes are in comm-hub.ts.
 */
import { LIBRARY_DOC_MIMES, libraryDocMime } from "./library-client";

/** `client_dm`: one person on the agency's team and one of the client's people, private to the two. */
export type CommKind = "client" | "internal_team" | "internal_group" | "dm" | "client_dm";

/** Messages are loaded this many at a time (older ones on "Load earlier"). */
export const COMM_PAGE_SIZE = 50;
export const COMM_MESSAGE_MAX = 5000;
export const COMM_FILES_PER_MESSAGE = 10;
/** The TEAM section of the rail shows this many rows before "See more". */
export const COMM_TEAM_ROWS = 6;

export type CommLast = { body: string; at: string; author: string | null; topic: string | null; files: number; deleted: boolean } | null;
export type CommSummary = { last: CommLast; unread: number; last_message_at: string | null; conversation_id: string | null };
export type CommRail = {
  me: string;
  can_manage_groups: boolean;
  team: CommSummary & { members: number };
  groups: (CommSummary & { name: string; members: number })[];
  teammates: (CommSummary & { user_id: string; name: string; online: boolean })[];
  clients: (CommSummary & { sub_account_id: string; name: string; mine: boolean })[];
  /** The caller's direct messages with clients' people (only those that exist). */
  client_dms: (CommSummary & { sub_account_id: string; client_name: string; user_id: string; name: string; online: boolean })[];
};

/** A client's "Messages" list: everyone on the agency's team they can message, with the DM once there is one. */
export type CommClientDm = CommSummary & { user_id: string; name: string; manager: boolean; online: boolean };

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

export type CommTopic = { id: string; name: string; isDefault: boolean; archived: boolean; position: number; unread: number; lastAt: string | null };
export type CommPerson = { id: string; name: string; side: "agency" | "client" | "former"; current: boolean; manager: boolean; label: string | null; online: boolean };
export type CommConversation = {
  id: string;
  kind: CommKind;
  agencyId: string;
  subAccountId: string | null;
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
};

/** Pick the topic to show: the asked one when it's in this conversation, else General. */
export function pickCommTopic(conv: Pick<CommConversation, "topics">, topicId?: string | null): CommTopic | null {
  return conv.topics.find((t) => t.id === topicId) ?? conv.topics.find((t) => t.isDefault) ?? conv.topics[0] ?? null;
}

export type CommFile = { id: string; name: string; mime: string; size: number; width: number | null; height: number | null; removed: boolean; image: boolean; video: boolean };
export type CommMovedEvent = { type: "moved"; by: string; by_name: string; from_topic: string; from_name: string; to_topic: string; to_name: string; message_id: string };
/** A finished call's line in # General (docs/COMM-HUB.md "Calls, callbacks and voice notes"). */
export type CommCallEvent = {
  type: "call";
  call_id: string;
  status: "declined" | "missed" | "cancelled" | "ended" | "failed";
  end_reason: string | null;
  direction: "to_agency" | "to_client";
  caller: string;
  caller_name: string;
  callee: string;
  callee_name: string;
  duration_s: number | null;
};
export type CommSystemEvent = CommMovedEvent | CommCallEvent;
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
  systemEvent: CommSystemEvent | null;
  /** Moved here from another topic (operators see where from). */
  movedFromName: string | null;
  replyCount: number;
  lastReplyAt: string | null;
  replyAuthors: string[];
  files: CommFile[];
  /** Only in the browser: the person's own message while it's being sent (no server copy yet). */
  pending?: boolean;
  /** Only in the browser, with `pending`: how many files are still uploading. */
  pendingFiles?: number;
};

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
