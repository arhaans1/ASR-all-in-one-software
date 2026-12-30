import files from "./voice-files.json";

/** A tiny WebAssembly module with one SIMD instruction, and one with a relaxed SIMD instruction: what this browser runs. */
const SIMD = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];

const validates = (bytes: number[]) => {
  try {
    return typeof WebAssembly === "object" && WebAssembly.validate(new Uint8Array(bytes));
  } catch {
    return false;
  }
};

export const VOICE_TOO_OLD = "Voice typing needs a newer browser. Update this one, or use the latest Chrome, Safari, Edge or Firefox.";

/** Why this browser can't do voice typing, or null when it can. */
export function voiceTypingProblem(w: Window & typeof globalThis = window): string | null {
  // Browsers give a page the microphone only over https (or on this machine).
  if (!w.isSecureContext) return "Voice typing needs a secure (https) page.";
  if (!validates(SIMD) || typeof w.DecompressionStream !== "function" || typeof w.Worker !== "function") return VOICE_TOO_OLD;
  if (typeof w.MediaRecorder !== "function" || typeof w.OfflineAudioContext !== "function" || !w.navigator.mediaDevices?.getUserMedia) return VOICE_TOO_OLD;
  return null;
}

/**
 * Where the model files are (scripts/voice-files.mjs puts them there): our public R2 bucket, else the app's own
 * static files. The folder names the TinyASR version, so an address never changes its content.
 */
export const voiceFilesBase = (r2Base: string, origin: string) => `${r2Base || `${origin}/_asr`}/${files.folder}`;
