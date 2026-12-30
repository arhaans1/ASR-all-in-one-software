/**
 * One take of voice typing, as a pure state machine (docs/COMM-HUB.md "Voice typing"): idle → asking (for the
 * microphone) → recording → writing (getting the model if it isn't here yet, then transcribing) → idle. The hook
 * (use-voice-typing.ts) does the work and reports back with the take's number, so an answer that comes after Cancel, or
 * from an earlier take, changes nothing.
 */

/** One take stops by itself just before two minutes. */
export const VOICE_TAKE_MAX_MS = 119_000;
/** Shorter than this was a slip of the finger, not speech. */
export const VOICE_TAKE_MIN_MS = 400;

export type VoiceState = {
  phase: "idle" | "asking" | "recording" | "writing";
  /** The number of the last tap on the microphone. */
  take: number;
  /** How long this take has recorded. */
  ms: number;
  /** The model's first download, 0 to 1; null when nothing is being downloaded. */
  download: number | null;
  /** How much of the take has been written down, 0 to 1. */
  written: number;
  /** What went wrong last, in plain words; gone with the next tap. */
  error: string | null;
};

export type VoiceEvent =
  | { type: "tap"; take: number }
  | { type: "granted"; take: number }
  | { type: "tick"; take: number; ms: number }
  | { type: "stop"; take: number }
  | { type: "cancel" }
  | { type: "download"; take: number; part: number | null }
  | { type: "written"; take: number; part: number }
  | { type: "done"; take: number }
  | { type: "failed"; take: number; error: string };

export const VOICE_IDLE: VoiceState = { phase: "idle", take: 0, ms: 0, download: null, written: 0, error: null };

const part = (n: number) => Math.max(0, Math.min(1, n));

export function voiceReducer(s: VoiceState, e: VoiceEvent): VoiceState {
  if (e.type === "tap") return s.phase === "idle" ? { ...VOICE_IDLE, phase: "asking", take: e.take } : s;
  if (e.type === "cancel") return s.phase === "idle" && !s.error ? s : { ...VOICE_IDLE, take: s.take };
  if (s.phase === "idle") return s;
  if (e.take !== s.take) return s;
  switch (e.type) {
    case "granted":
      return s.phase === "asking" ? { ...s, phase: "recording" } : s;
    case "tick":
      return s.phase === "recording" ? { ...s, ms: Math.min(Math.max(s.ms, e.ms), VOICE_TAKE_MAX_MS) } : s;
    case "stop":
      return s.phase === "recording" ? { ...s, phase: "writing" } : s;
    case "download":
      return { ...s, download: e.part === null ? null : part(e.part) };
    case "written":
      return s.phase === "writing" ? { ...s, download: null, written: Math.max(s.written, part(e.part)) } : s;
    case "done":
      return s.phase === "writing" ? { ...VOICE_IDLE, take: s.take } : s;
    case "failed":
      return { ...VOICE_IDLE, take: s.take, error: e.error };
  }
}

/** 0:07, 1:59. */
export const takeTime = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
