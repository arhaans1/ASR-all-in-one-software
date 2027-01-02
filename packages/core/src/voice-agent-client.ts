/** Calls with the voice Account Manager (docs/VOICE-AGENT.md): shapes the browser and the server share. */

/** The entry next to the people in "Call Account Manager". */
export type VoiceAgentCard = { name: string; avatar: string; notice: string };

/** A tool as the model sees it: a small JSON Schema (string, number, boolean and string lists only, so every provider takes it). */
export type VoiceToolSpec = {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, { type: "string" | "number" | "integer" | "boolean"; description: string; enum?: string[] }>; required: string[] };
};

/** What the page needs to talk to the provider. The provider's key never leaves the server. */
export type VoiceConnect =
  /** Our server made the call with the page's offer: this is the answer. */
  | { kind: "webrtc"; sdp: string; firstLine: string }
  /** One-time token in the protocols; the page sends the session itself. */
  | { kind: "xai"; url: string; protocols: string[]; session: Record<string, unknown>; firstLine: string }
  /** A signed address; `init` is the first message. */
  | { kind: "elevenlabs"; url: string; protocols: string[]; init: Record<string, unknown> }
  /** A one-time token in the address; everything it was told is locked in that token. */
  | { kind: "gemini"; url: string; protocols: string[]; setup: Record<string, unknown>; firstLine: string }
  /** Mixed mode: turn by turn through our own server (POST /api/voice-agent/turn). */
  | { kind: "turns" };
export type VoiceTransport = "webrtc" | "websocket" | "turns";

/**
 * Mixed mode, one turn: the page posts what the person said, the answer comes back as lines of JSON as it's made.
 * Sound in is 16 kHz, sound out 24 kHz, both 16-bit mono.
 */
export type VoiceTurnEvent =
  | { t: "heard"; text: string }
  /** The next sentence; its sound follows. */
  | { t: "say"; text: string }
  | { t: "audio"; d: string }
  /** It said goodbye: hang up once it has finished speaking. */
  | { t: "bye" }
  /** Hand the call over to this teammate once it has finished speaking. */
  | { t: "hand_off"; to: VoiceHandOff }
  | { t: "error"; message: string };
export const VOICE_TURN_MAX_SECONDS = 60;

export type VoiceCallStart = { callId: string; transport: VoiceTransport; maxSeconds: number; name: string; avatar: string; notice: string; record: boolean };
/** One thing said: `seq` orders them and is its key, so a corrected line replaces itself. */
export type VoiceLine = { seq: number; who: "agent" | "person"; text: string; at: number };
/** The teammate the page rings next. */
export type VoiceHandOff = { id: string; name: string; manager: boolean };
/** What a tool gives back to the model; `end`: the page ends the call once the agent has finished speaking, and then rings `handOff` if there is one. */
export type VoiceToolResult = { ok: boolean; text: string; end?: boolean; handOff?: VoiceHandOff };
/** A call from the Account Manager, ringing now. */
export type VoiceRing = VoiceAgentCard & { id: string; subAccountId: string; createdAt: string };

/** The page says the call is still on this often. */
export const VOICE_BEAT_MS = 12_000;

export type VoiceCallEntry = {
  id: string;
  subAccountId: string | null;
  account: string | null;
  person: string;
  direction: "inbound" | "outbound" | "test";
  status: "starting" | "ringing" | "active" | "ended" | "missed" | "declined" | "failed";
  purpose: string;
  createdAt: string;
  durationS: number;
  provider: string | null;
  summaryStatus: "none" | "pending" | "processing" | "ready" | "failed";
  summaryError: string | null;
  summary: string;
  actionItems: { text: string; owner: string | null }[];
  decisions: string[];
  notes: string[];
  recordingId: string | null;
};
export type VoiceUsage = { id: string | null; name: string; calls: number; seconds: number };

// ── Meetings it can book, and the calls it makes ──

export type VoiceMeetingType = { id: string; name: string; whenToUse: string; minutes: number; memberIds: string[]; days: string[]; fromTime: string; toTime: string; timezone: string };
/** One of the client's people; `rings`: a device of theirs takes notifications, so a call reaches them with the app closed. */
export type VoiceClientPerson = { id: string; name: string; rings: boolean };
export type VoiceSchedule = {
  id: string; kind: "weekly" | "before_meeting" | "once"; userId: string | null; person: string | null; purpose: string; days: string[]; atTime: string | null; timezone: string; minutesBefore: number | null; enabled: boolean;
  nextRunAt: string | null; lastRunAt: string | null; lastError: string;
};
