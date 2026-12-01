/**
 * Browser-safe: what the host of a live webinar is showing right now, and the log that turns the
 * live session into a replay with the same chat, offers, polls and handouts ("replica replay").
 */
import type { Interaction } from "./webinar-interactions";

export type LiveLogEntry = { at: number; kind: "offer" | "poll" | "handout" | "announcement"; id: string | null; text?: string | null };

export type LiveState = {
  status: "idle" | "live" | "ended";
  startedAt: string | null;
  endedAt: string | null;
  /** The offer (a moment id) on screen now. */
  offerId: string | null;
  /** The poll open now, and when it opened. */
  pollId: string | null;
  /** Handouts shared so far. */
  handoutIds: string[];
  /** Banner above the video. */
  announcement: string | null;
  /** on: everyone chats; questions: Q&A only; off: no chat. */
  chat: "on" | "questions" | "off";
  /** Registrations that can't post. */
  muted: string[];
  /** Seconds from the start → what was shown, for the replay. */
  log: LiveLogEntry[];
};

export const EMPTY_LIVE_STATE: LiveState = { status: "idle", startedAt: null, endedAt: null, offerId: null, pollId: null, handoutIds: [], announcement: null, chat: "on", muted: [], log: [] };

export function parseLiveState(raw: unknown): LiveState {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return {
    status: s.status === "live" || s.status === "ended" ? s.status : "idle",
    startedAt: str(s.startedAt),
    endedAt: str(s.endedAt),
    offerId: str(s.offerId),
    pollId: str(s.pollId),
    handoutIds: arr(s.handoutIds),
    announcement: str(s.announcement),
    chat: s.chat === "questions" || s.chat === "off" ? s.chat : "on",
    muted: arr(s.muted),
    log: Array.isArray(s.log)
      ? (s.log as LiveLogEntry[]).filter((e) => e && typeof e.at === "number" && ["offer", "poll", "handout", "announcement"].includes(e.kind)).slice(0, 2000)
      : [],
  };
}

/** Seconds since the host went live. */
export const liveElapsed = (state: LiveState, now = Date.now()) => (state.startedAt ? Math.max(0, Math.floor((now - Date.parse(state.startedAt)) / 1000)) : 0);

/**
 * The live session as timed moments for the replay: the public chat at the second it was sent, and
 * each offer, poll, handout and announcement at the second the host showed it (until the next one).
 */
export function replicaMoments(state: LiveState, prepared: Interaction[], chat: { name: string; body: string; host: boolean; created_at: string }[]): Interaction[] {
  if (!state.startedAt) return [];
  const start = Date.parse(state.startedAt);
  const end = state.endedAt ? Math.max(0, Math.floor((Date.parse(state.endedAt) - start) / 1000)) : null;
  const byId = new Map(prepared.map((p) => [p.id, p]));
  const out: Interaction[] = [];
  chat.forEach((m, i) => {
    const at = Math.max(0, Math.floor((Date.parse(m.created_at) - start) / 1000));
    if (end === null || at <= end) out.push({ id: `rc${i}x`, type: "chat", at, name: m.name, text: m.body.slice(0, 500), host: m.host });
  });
  const log = [...state.log].sort((a, b) => a.at - b.at);
  log.forEach((e, i) => {
    const next = log.slice(i + 1).find((x) => x.kind === e.kind);
    const until = next ? next.at : end;
    if (e.kind === "announcement") {
      if (e.text) out.push({ id: `ra${i}x`, type: "announcement", at: e.at, text: e.text.slice(0, 300), until: until ?? null });
      return;
    }
    if (!e.id) return;
    const p = byId.get(e.id);
    if (!p || p.type !== e.kind) return;
    if (p.type === "offer") out.push({ ...p, id: `ro${i}x`, at: e.at, until: until ?? null });
    else if (p.type === "poll") out.push({ ...p, at: e.at, duration: Math.max(10, Math.min(3600, (until ?? e.at + p.duration) - e.at)) });
    else if (p.type === "handout") out.push({ ...p, id: `rh${i}x`, at: e.at });
  });
  return out.sort((a, b) => a.at - b.at);
}
