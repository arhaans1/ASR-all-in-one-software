import type { VoiceLanguage } from "./languages";

/** What the page and the voice typing worker say to each other. `take` is the engine's own number for each request. */
export type ToVoiceWorker =
  | { type: "prepare"; language: VoiceLanguage; base: string }
  | { type: "transcribe"; take: number; language: VoiceLanguage; base: string; sound: Float32Array<ArrayBuffer> };

export type FromVoiceWorker =
  /** The first download, 0 to 1. */
  | { type: "download"; part: number }
  /** Everything for the language is in memory. */
  | { type: "ready" }
  | { type: "written"; take: number; part: number }
  | { type: "text"; take: number; text: string }
  /** `take`: null when getting the model failed. */
  | { type: "failed"; take: number | null; reason: "download" | "transcribe" };

/** TinyASR listens at this rate, in one channel. */
export const VOICE_SAMPLE_RATE = 16_000;
