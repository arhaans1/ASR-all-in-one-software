/**
 * Messages' shapes and display helpers (docs/COMMUNITY.md "Messages"), browser-safe: the portal's client components
 * import them as `@asr/core/member-messages-view`. The database functions live in member-messages.ts.
 */

export type GroupChatMode = "everyone" | "team" | "off";
export type ThreadFace = { contact_id: string; name: string; avatar_url: string | null };

export type InboxThread = {
  id: string;
  kind: "dm" | "group";
  title: string;
  /** The other member of a DM. */
  contact_id: string | null;
  avatar_url: string | null;
  has_photo: boolean;
  member_count: number;
  /** A group's first two other members, for its stacked avatars. */
  faces: ThreadFace[] | null;
  last_at: string;
  last_body: string | null;
  last_kind: "text" | "image" | "file" | "voice" | "system" | null;
  last_deleted: boolean;
  last_from_me: boolean;
  last_sender: string | null;
  muted: boolean;
  pinned: boolean;
  archived: boolean;
  /** A DM's other member can still be messaged (still in the portal). */
  active: boolean;
  last_active_at: string | null;
  unread: number;
};
export type Inbox = { enabled: boolean; threads: InboxThread[]; inbox_topic?: string; can_create_group?: boolean; group_mode?: GroupChatMode };

export type ThreadMember = {
  contact_id: string;
  name: string;
  avatar_url: string | null;
  role: "owner" | "admin" | "member";
  last_read_at: string | null;
  joined_at: string;
  last_active_at: string | null;
  /** The opaque key their typing pings carry. */
  key: string;
  me: boolean;
  /** I blocked them (their group messages are folded away for me). */
  blocked: boolean;
  team: boolean;
};
export type MessageFile = { id: string; kind: "image" | "file" | "voice"; name: string; mime: string; size: number; width: number | null; height: number | null; duration_ms: number | null };
export type ThreadMessage = {
  id: string;
  sender: string;
  mine: boolean;
  kind: "text" | "image" | "file" | "voice" | "system";
  body: string | null;
  at: string;
  edited_at: string | null;
  deleted: boolean;
  reply_to: { id: string; sender: string; name: string; body: string | null; kind: string; deleted: boolean } | null;
  files: MessageFile[];
};
export type WhyNot = "no_access" | "blocked_by_me" | "blocked_me" | "other_gone";
export type Thread = {
  id: string;
  kind: "dm" | "group";
  title: string;
  has_photo: boolean;
  other: string | null;
  /** Realtime topic for this thread's pings (content-free). */
  topic: string;
  my_key: string;
  role: "owner" | "admin" | "member";
  muted: boolean;
  pinned: boolean;
  archived: boolean;
  last_read_at: string | null;
  can_send: boolean;
  why_not: WhyNot | null;
  members: ThreadMember[];
  messages: ThreadMessage[];
  /** Older messages to load. */
  more: boolean;
  /** Pass back as `after` for the next live update. */
  now: string;
};
export type MessagePerson = { contact_id: string; name: string; avatar_url: string | null; team?: boolean };
export type NewChatPerson = MessagePerson & { last_active_at: string | null; can_send: boolean; blocked_by_me: boolean; thread_id: string | null };

// ── Display helpers (used by the portal and its tests) ──────────────────────────────────────────────────────

/** The inbox's one-line preview of the last message. */
export function lastMessagePreview(t: Pick<InboxThread, "last_body" | "last_kind" | "last_deleted" | "last_from_me" | "last_sender" | "kind">) {
  if (t.last_kind === null) return "";
  if (t.last_deleted) return "Message deleted";
  const what = t.last_kind === "system" ? (t.last_body ?? "") : t.last_body?.trim() ? t.last_body : t.last_kind === "image" ? "Photo" : t.last_kind === "voice" ? "Voice message" : t.last_kind === "file" ? "File" : "";
  if (t.last_kind === "system") return what;
  const who = t.last_from_me ? "You: " : t.kind === "group" && t.last_sender ? `${t.last_sender.split(" ")[0]}: ` : "";
  return `${who}${what}`;
}

/** "Online", "Active 5m ago", "Active 3h ago", "Active 2d ago" (online: active in the last 3 minutes). */
export function presenceLabel(lastActiveAt: string | null, now = Date.now()): { online: boolean; label: string | null } {
  if (!lastActiveAt) return { online: false, label: null };
  const mins = Math.max(0, Math.floor((now - Date.parse(lastActiveAt)) / 60_000));
  if (mins < 3) return { online: true, label: "Online" };
  if (mins < 60) return { online: false, label: `Active ${mins}m ago` };
  const hours = Math.floor(mins / 60);
  if (hours < 24) return { online: false, label: `Active ${hours}h ago` };
  const days = Math.floor(hours / 24);
  return { online: false, label: days < 30 ? `Active ${days}d ago` : null };
}

/**
 * Read receipts under the member's own last message: "Seen" in a DM once the other read it, "Seen by N" in a group
 * (everyone else who read it). Null when nobody has yet, or the last message isn't the member's.
 */
export function seenLabel(thread: Pick<Thread, "kind" | "members" | "messages">): { messageId: string; label: string } | null {
  const last = [...thread.messages].reverse().find((m) => m.kind !== "system" && !m.deleted);
  if (!last?.mine) return null;
  const others = thread.members.filter((m) => !m.me);
  const seen = others.filter((m) => m.last_read_at && Date.parse(m.last_read_at) >= Date.parse(last.at));
  if (!seen.length) return null;
  if (thread.kind === "dm") return { messageId: last.id, label: "Seen" };
  return { messageId: last.id, label: seen.length === others.length && others.length > 1 ? "Seen by everyone" : `Seen by ${seen.length}` };
}

/** Whether the member can still edit a message they sent (15 minutes). */
export const canEditMessage = (m: Pick<ThreadMessage, "mine" | "kind" | "deleted" | "at">, now = Date.now()) =>
  m.mine && m.kind !== "system" && !m.deleted && now - Date.parse(m.at) < 15 * 60_000;
