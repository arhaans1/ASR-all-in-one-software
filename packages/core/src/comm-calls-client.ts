/**
 * Client calls, callbacks and voice notes (docs/COMM-HUB.md "Calls, callbacks and voice notes"): types and small
 * helpers the browser uses too (no database or server code here). Calls are browser to browser (WebRTC); nobody's
 * phone number is kept or shown anywhere.
 */

export const CALL_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type CallDay = (typeof CALL_DAYS)[number];
export const CALL_DAY_LABELS: Record<CallDay, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

/** Whether the Account Manager can take a call now. */
export type CallState = "disabled" | "online" | "busy" | "offline" | "after_hours";
/** What a teammate sets for themselves. */
export type CallStatus = "online" | "busy" | "offline";
export const CALL_STATUSES: CallStatus[] = ["online", "busy", "offline"];

export type CallHours = { days: CallDay[]; from: string; to: string; timezone: string };
export type CallSettings = CallHours & { userId: string; enabled: boolean; status: CallStatus };
/** Office hours until someone changes them: Monday to Friday, 10 am to 7 pm, India time. */
export const DEFAULT_CALL_HOURS: CallHours = { days: ["mon", "tue", "wed", "thu", "fri"], from: "10:00", to: "19:00", timezone: "Asia/Kolkata" };

export type CallAvailability = {
  enabled: boolean;
  manager: { id: string; name: string } | null;
  state: CallState;
  /** Whether this person sees "Call Account Manager" (the client's people only). */
  canCall: boolean;
  hours: CallHours | null;
  /** Whom this person can call (the client's people only): the team's people with Client calls on, the Account Manager first. */
  people: CallablePerson[];
};
/** One of the agency's people a client can call. */
export type CallablePerson = { id: string; name: string; manager: boolean; state: CallState; hours: CallHours | null };

export type CallRole = "caller" | "callee";
export type CallStatusValue = "ringing" | "accepted" | "declined" | "missed" | "cancelled" | "ended" | "failed";
export type CallView = {
  id: string;
  agencyId: string;
  subAccountId: string;
  conversationId: string;
  direction: "to_agency" | "to_client";
  status: CallStatusValue;
  role: CallRole;
  caller: { id: string; name: string };
  callee: { id: string; name: string };
  clientName: string;
  callbackId: string | null;
  createdAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  /** The other side's session description (callee: the offer while ringing; caller: the answer once accepted). */
  offer: string | null;
  answer: string | null;
  /** The other side's ICE candidates found after its description went out (trickle ICE), in order. */
  candidates: CallCandidate[];
  /** Reconnecting (an ICE restart): the caller's latest offer number, with the offer (callee) or answer (caller). */
  restart: { seq: number; offer: string | null; answer: string | null } | null;
  /** Why the call ended (once it has). */
  endReason: CallEndReason | null;
  /** Whether the audio went through a TURN relay. */
  relayed: boolean | null;
  /** The conference this call has grown into, while that's on (someone was added). */
  roomId: string | null;
  /** Whether it's being recorded (null: not on yet, or over). */
  recording: CallRecordingState | null;
};

// ── Call recordings (docs/COMM-HUB.md "Call recordings") ──

/** What someone on a client call knows about its recording. Clients only ever get `on`. */
export type CallRecordingState = {
  on: boolean;
  /** The agency's side: they can start and stop it. */
  can: boolean;
  id?: string | null;
  /** Whose page records. */
  by?: string | null;
  /** This call should be recorded on its own (the agency's setting, and nobody pressed Stop on it). */
  auto?: boolean;
  /** Someone pressed Stop and it hasn't been started again. */
  stopped?: boolean;
};
export const CALL_RECORDINGS_BUCKET = "call-recordings";
/** The page sends what it recorded this often, so a closed tab loses no more than this. */
export const CALL_RECORDING_SLICE_MS = 10_000;
/** Speech in Opus or AAC; a 4-hour call (the longest) is then about 43 MB, under the bucket's 50. */
export const CALL_RECORDING_BITRATE = 24_000;
/** What browsers record in, best first: Chrome, Edge, Firefox; Safari. */
export const CALL_RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/ogg;codecs=opus"] as const;

export type CallTranscriptStatus = "waiting" | "pending" | "processing" | "ready" | "failed";
export type CallTranscriptSegment = { start: number; end: number; speaker: string | null; text: string };
export type CallRecordingPerson = { id: string; name: string; side: "agency" | "client" };
/** A recording, as the agency's Calls tab and the MCP tools show it. */
export type CallRecordingEntry = {
  id: string;
  subAccountId: string;
  callId: string | null;
  startedAt: string;
  durationMs: number;
  /** recording: still being made. uploaded: being put together. ready: can be played. */
  status: "recording" | "uploaded" | "ready";
  participants: CallRecordingPerson[];
  transcriptStatus: CallTranscriptStatus;
  transcriptError: string | null;
  /** The transcript's first words. */
  snippet: string | null;
};
export type CallTranscript = { text: string; segments: CallTranscriptSegment[]; language: string | null };

/** "0:05", "1:02:09": where a line of the transcript is in the recording. */
export function formatCue(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

// ── Calls with more people (docs/COMM-HUB.md "Group calls, huddles and team calls") ──

/** Most people on one call: everyone's browser sends its sound to everyone else's (a WebRTC mesh). */
export const CALL_MAX_PEOPLE = 6;
/** direct: two teammates (the agency's, a client account's own in My team, or an internal workspace's). huddle: a team chat's open call. conference: a client call someone was added to. group: an internal workspace's call with several of its team. */
export type CallRoomKind = "direct" | "huddle" | "conference" | "group";
/** `account`: an account's own people calling each other: a My team call, which the agency can't see, join or record, or an internal workspace's team. */
export type CallRoomSide = "agency" | "client" | "account";
export type CallRoomPerson = {
  id: string;
  name: string;
  side: CallRoomSide;
  /** Clients only ever see "joined". */
  state: "joined" | "ringing" | "declined" | "missed";
  /** The page they're on it from (null: it hasn't connected yet). */
  session: string | null;
  /** Of two people, the one who joined later (the higher number) makes the offer. */
  seq: number;
  muted: boolean;
  /** Their camera is on (side `account`). */
  camera: boolean;
  /** You two talk over the client call's own connection. */
  onCall: boolean;
};
/** One WebRTC message from another page on the call. `gen` numbers the tries at connecting those two. */
export type CallRoomPayload =
  | { gen: number; type: "offer" | "answer"; sdp: string }
  | { gen: number; type: "ice"; candidates: CallCandidate[] }
  | { gen: number; type: "again" };
export type CallRoomSignal = { id: number; from: string; session: string; payload: CallRoomPayload };
export type CallRoomMessage = { to: string; session: string; payload: CallRoomPayload };
export type CallRoomView = {
  id: string;
  kind: CallRoomKind;
  agencyId: string;
  subAccountId: string | null;
  conversationId: string;
  callId: string | null;
  callLive: boolean;
  /** The huddle's chat, or the client's name. */
  title: string | null;
  side: CallRoomSide;
  /** Whether this person can add others (the agency's side of a client call; anyone on an internal workspace's call). */
  canAdd: boolean;
  people: CallRoomPerson[];
  /** A conference's recording (null: a team call or huddle, which are never recorded). */
  recording: CallRecordingState | null;
};
/** What a page on the call gets each time it asks: the call and its messages, or that it's over for this page. */
export type CallRoomSync =
  | { on: true; room: CallRoomView; signals: CallRoomSignal[] }
  | { on: false; moved: boolean; /** What the other person of a 1:1 team call did. */ answer: string | null };
/** A ring into a call: a teammate calling (you alone, or a group), or someone adding you to a call. */
export type CallInvite = {
  id: string;
  roomId: string;
  kind: CallRoomKind;
  side: CallRoomSide;
  createdAt: string;
  from: { id: string; name: string };
  /** Who the call is with (the client's name for the team, their person for the client's people). */
  with: string | null;
};
export type CallInvitee = { id: string; name: string; side: CallRoomSide; online: boolean; busy: boolean };
export type Huddle = { id: string; startedAt: string; people: { id: string; name: string }[]; mine: boolean };

/** "is calling", "is inviting you to a group call", or "is adding you to a call with Acme". */
export const inviteLabel = (i: Pick<CallInvite, "kind" | "with">) =>
  i.kind === "direct" ? "is calling" : i.kind === "group" ? "is inviting you to a group call" : i.kind === "huddle" ? "is inviting you to a huddle" : `is adding you to a call with ${i.with ?? "a client"}`;

/** One line of an internal workspace's Calls tab: a 1:1 call, a group call or a huddle this person was on or was rung for. */
export type WorkspaceCall = {
  id: string;
  kind: "direct" | "huddle" | "group";
  startedBy: string | null;
  createdAt: string;
  endedAt: string | null;
  /** What this person did: joined (it's still on), left (they were on it), declined, missed, cancelled or ringing. */
  mine: string;
  /** From the second person joining to the end; null when nobody else joined, or it's still on. */
  durationS: number | null;
  /** The one who started it first. `joined`: they were on it. */
  people: { id: string; name: string; state: string; joined: boolean }[];
};
/** How a workspace call reads for one person on the Calls tab. */
export function describeWorkspaceCall(c: WorkspaceCall, me: string): { title: string; detail: string; missed: boolean; outgoing: boolean } {
  const outgoing = c.startedBy === me;
  const others = c.people.filter((p) => p.id !== me);
  const starter = c.people.find((p) => p.id === c.startedBy)?.name.split(" ")[0] ?? "Someone";
  const mineJoined = c.people.find((p) => p.id === me)?.joined ?? false;
  const missed = !mineJoined && c.mine !== "declined" && c.mine !== "ringing";
  const joined = others.filter((p) => p.joined).map((p) => p.name);
  const title =
    c.kind === "huddle" ? (missed ? `Missed huddle invite from ${starter}` : joined.length ? `Huddle with ${namesOf(joined)}` : "Huddle")
    : c.kind === "group" ? (missed ? `Missed group call from ${starter}` : `Group call with ${namesOf(joined.length ? joined : others.map((p) => p.name))}`)
    : outgoing ? `You called ${others[0]?.name.split(" ")[0] ?? "someone"}`
    : missed ? `Missed call from ${starter}` : `${starter} called you`;
  const answer = c.kind === "direct" ? others[0]?.state : null;
  const detail =
    c.mine === "ringing" ? "Ringing"
    : missed ? "Missed"
    : c.mine === "declined" ? "Declined"
    : !c.endedAt ? "On now"
    : c.durationS != null ? formatCallDuration(c.durationS * 1000)
    : c.kind === "huddle" ? "Nobody joined"
    : answer === "declined" ? "Declined" : "No answer";
  return { title, detail, missed, outgoing };
}

/** Whether this page makes the offer to that person (so the two never both do). */
export const makesOffer = (me: { id: string; seq: number }, them: { id: string; seq: number }) => (me.seq === them.seq ? me.id > them.id : me.seq > them.seq);

/** "Asha", "Asha and Ravi", "Asha, Ravi and 2 more". */
export function namesOf(names: string[]): string {
  const first = names.map((n) => n.split(" ")[0] || n);
  if (first.length <= 1) return names[0] ?? "";
  if (first.length <= 3) return `${first.slice(0, -1).join(", ")} and ${first.at(-1)}`;
  return `${first.slice(0, 2).join(", ")} and ${first.length - 2} more`;
}
/** One line of the Calls tab. */
export type CallLogEntry = {
  id: string;
  direction: CallView["direction"];
  status: CallStatusValue;
  endReason: CallEndReason | null;
  caller: { id: string; name: string };
  callee: { id: string; name: string };
  createdAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  /** How long the two talked, once answered. */
  durationS: number | null;
};
/** A browser ICE candidate (RTCIceCandidateInit). */
export type CallCandidate = { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null };
export type CallEndReason = "hung_up" | "declined" | "cancelled" | "no_answer" | "no_route" | "dropped" | "page_closed" | "timed_out";
/** What the browser can say about why it ended a call (the rest follows from who ended it and when). */
export type CallEndDetail = "no_route" | "dropped" | "page_closed";

export type CallbackStatus = "pending" | "scheduled" | "done" | "cancelled";
export type CallbackCard = {
  id: string;
  messageId: string;
  status: CallbackStatus;
  preferredAt: string;
  scheduledFor: string | null;
  note: string;
  requestedBy: string | null;
  requesterName: string;
  assigneeName: string | null;
  doneAt: string | null;
  doneByName: string | null;
};

/**
 * Ringing this long with no answer offers a callback or a voice note instead. 45 seconds, like phone networks: long
 * enough to find a phone in a bag (the database lets a ring be answered for 60 seconds).
 */
export const CALL_RING_TIMEOUT_MS = 45_000;
/** A dropped connection gets this long to come back (an ICE restart) before the call ends. */
export const CALL_RECONNECT_MS = 10_000;
/** Most late ICE candidates sent at once (the database takes 50 a time, 200 a side). */
export const CALL_CANDIDATES_BATCH = 50;
export const CALLBACK_NOTE_MAX = 500;
export const VOICE_NOTE_MAX_MS = 5 * 60_000;
export const VOICE_NOTE_MAX_BYTES = 10 * 1024 * 1024;
/** Longest session description we send (the database allows 20,000 characters). */
export const CALL_SDP_MAX = 20_000;

export const CALL_STATE_LABELS: Record<CallState, string> = {
  online: "Online",
  busy: "Busy",
  offline: "Offline",
  after_hours: "After hours",
  disabled: "Calls off",
};

/** 75000 → "1:15". */
export function formatCallDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** How a finished call reads for one person: in the chat's call line and on the Calls tab. */
export function describeCall(
  c: { status: CallStatusValue; caller: { id: string; name: string }; callee: { id: string; name: string }; durationS: number | null },
  me: string,
): { title: string; detail: string; missed: boolean; outgoing: boolean } {
  const outgoing = c.caller.id === me;
  const incoming = c.callee.id === me;
  const first = (n: string) => n.split(" ")[0] || n;
  const missed = c.status === "missed" || c.status === "cancelled";
  const title = outgoing
    ? `You called ${first(c.callee.name)}`
    : incoming
      ? missed ? `Missed call from ${first(c.caller.name)}` : `${first(c.caller.name)} called you`
      : `${first(c.caller.name)} called ${first(c.callee.name)}`;
  const detail =
    c.status === "ended" && c.durationS != null ? formatCallDuration(c.durationS * 1000)
    : c.status === "ended" ? "Call ended"
    : c.status === "declined" ? "Declined"
    : c.status === "failed" ? "Couldn't connect"
    : outgoing ? "No answer"
    : "Missed";
  return { title, detail, missed: missed && !outgoing, outgoing };
}

/** "10:00" → "10 am", "19:30" → "7:30 pm". */
export function formatHourLabel(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const suffix = h >= 12 ? "pm" : "am";
  const h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, "0")} ${suffix}` : `${h12} ${suffix}`;
}

/** "Mon–Fri, 10 am–7 pm (Asia/Kolkata)". Consecutive days are shown as a range. */
export function formatCallHours(hours: CallHours): string {
  const idx = [...new Set(hours.days)].map((d) => CALL_DAYS.indexOf(d)).filter((i) => i >= 0).sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1] === idx[j]! + 1) j++;
    const a = CALL_DAY_LABELS[CALL_DAYS[idx[i]!]!];
    const b = CALL_DAY_LABELS[CALL_DAYS[idx[j]!]!];
    parts.push(j - i >= 2 ? `${a}–${b}` : j > i ? `${a}, ${b}` : a);
    i = j + 1;
  }
  const days = idx.length === 7 ? "Every day" : parts.join(", ");
  return `${days}, ${formatHourLabel(hours.from)}–${formatHourLabel(hours.to)} (${hours.timezone})`;
}

/** STUN always; a TURN server too when the server has one set up (NEXT_PUBLIC_TURN_URL, TURN_USERNAME, TURN_CREDENTIAL). */
export type IceServer = { urls: string | string[]; username?: string; credential?: string };
/**
 * Cloudflare's TURN service answers "generate-ice-servers" with STUN and TURN addresses and short-lived credentials.
 * Keeps only well-formed entries (stun:, turn: or turns: addresses), so nothing else reaches the browser.
 */
export function cloudflareIceServers(body: unknown): IceServer[] {
  const list = (body as { iceServers?: unknown } | null)?.iceServers;
  if (!Array.isArray(list)) return [];
  const out: IceServer[] = [];
  for (const s of list) {
    if (!s || typeof s !== "object") continue;
    const e = s as { urls?: unknown; username?: unknown; credential?: unknown };
    const urls = (Array.isArray(e.urls) ? e.urls : [e.urls]).filter((u): u is string => typeof u === "string" && /^(stun|turns?):/.test(u));
    if (!urls.length) continue;
    const turn = urls.some((u) => /^turns?:/.test(u));
    if (turn && (typeof e.username !== "string" || typeof e.credential !== "string")) continue;
    out.push({ urls, ...(turn ? { username: e.username as string, credential: e.credential as string } : {}) });
  }
  return out;
}
export function callIceServers(turn: { url?: string | null; username?: string | null; credential?: string | null } = {}): IceServer[] {
  const servers: IceServer[] = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  const urls = (turn.url ?? "").split(",").map((u) => u.trim()).filter((u) => /^turns?:/.test(u));
  if (urls.length) servers.push({ urls, ...(turn.username ? { username: turn.username } : {}), ...(turn.credential ? { credential: turn.credential } : {}) });
  return servers;
}

/** A recording's type as the browser reports it ("audio/webm;codecs=opus") → what we store, or null when it isn't one we keep. */
export function voiceNoteType(mime: string): { mime: "audio/webm" | "audio/mp4" | "audio/ogg"; ext: "webm" | "m4a" | "ogg" } | null {
  const base = mime.split(";")[0]!.trim().toLowerCase();
  if (base === "audio/webm" || base === "video/webm") return { mime: "audio/webm", ext: "webm" };
  if (base === "audio/mp4" || base === "audio/x-m4a" || base === "audio/aac") return { mime: "audio/mp4", ext: "m4a" };
  if (base === "audio/ogg") return { mime: "audio/ogg", ext: "ogg" };
  return null;
}

/**
 * What to tell someone whose microphone couldn't start (a getUserMedia error's name, "no-device" when the browser lists
 * none, or "unsupported" when the page can't use one at all).
 */
export function microphoneProblem(name: string | null | undefined): string {
  switch (name) {
    case "unsupported":
      return "This browser can't use a microphone here. Open the app over https in Chrome, Safari, Edge or Firefox.";
    case "no-device":
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      return "No microphone was found. Connect one (or check it's switched on), then try again.";
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "Microphone access is blocked. Allow the microphone for this site in your browser's settings, then try again.";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "Your microphone couldn't start. It may be in use by another app; close it and try again.";
    default:
      return "Your microphone couldn't start. Check it's connected and allowed for this site, then try again.";
  }
}
