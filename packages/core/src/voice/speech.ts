import type { BrainLanguage, ProviderVoice, VoiceProvider } from "../ai-brain-client";
import { ask, VoiceProviderError } from "./adapter";

/**
 * Hearing and speaking on their own, for mixed mode (docs/VOICE-AGENT.md "Mixed mode"): another model does the thinking.
 * Sound in is 16 kHz, sound out 24 kHz, both 16-bit mono PCM.
 */
export type SpeechProvider = "sarvam" | "elevenlabs";
export type SpeechSession = { key: string; model: string; voice: string; language: BrainLanguage };
export type Speech = {
  hear(s: SpeechSession, pcm: Uint8Array, signal: AbortSignal, f: typeof fetch): Promise<string>;
  speak(s: SpeechSession, text: string, signal: AbortSignal, f: typeof fetch): Promise<ReadableStream<Uint8Array>>;
  /** The voices of this account there; `search` also looks in the provider's public library, when it has one. */
  voices(key: string, search: string, f: typeof fetch): Promise<ProviderVoice[]>;
};
const body = (provider: VoiceProvider, res: Response) => {
  if (!res.body) throw new VoiceProviderError(`${provider === "sarvam" ? "Sarvam AI" : "ElevenLabs"} sent no sound. Please try again.`);
  return res.body;
};

function wav(pcm: Uint8Array, rate: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const ascii = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, "RIFF"); v.setUint32(4, 36 + pcm.length, true); ascii(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); ascii(36, "data"); v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

// ── Sarvam AI ──

const SARVAM = "https://api.sarvam.ai";
const sarvamLang = (l: BrainLanguage) => (l === "english" ? "en-IN" : "hi-IN");
/** Cloned voices have their own ids. */
const isClone = (voice: string) => voice.startsWith("svc-");
const sarvam: Speech = {
  async hear(s, pcm, signal, f) {
    const form = new FormData();
    form.set("file", new Blob([wav(pcm, 16_000)], { type: "audio/wav" }), "turn.wav");
    form.set("model", "saaras:v4");
    // Hindi words in Devanagari, English words in English: what the thinking model and the voice both read best.
    form.set("mode", "codemix");
    form.set("language_code", sarvamLang(s.language));
    const res = await ask("sarvam", f, `${SARVAM}/speech-to-text`, { method: "POST", headers: { "api-subscription-key": s.key }, body: form, signal });
    return ((await res.json()) as { transcript?: string }).transcript?.trim() ?? "";
  },
  async speak(s, text, signal, f) {
    const shared = { text, language_code: sarvamLang(s.language), output_audio_codec: "linear16", speech_sample_rate: 24_000 };
    if (isClone(s.voice)) {
      const form = new FormData();
      for (const [k, v] of Object.entries({ ...shared, voice_id: s.voice })) form.set(k, String(v));
      return body("sarvam", await ask("sarvam", f, `${SARVAM}/voices/clone/stream`, { method: "POST", headers: { "api-subscription-key": s.key }, body: form, signal }));
    }
    return body("sarvam", await ask("sarvam", f, `${SARVAM}/text-to-speech/stream`, {
      method: "POST",
      headers: { "api-subscription-key": s.key, "content-type": "application/json" },
      body: JSON.stringify({ ...shared, model: s.model, speaker: s.voice, enable_preprocessing: true }),
      signal,
    }));
  },
  async voices(key, search, f) {
    const q = new URLSearchParams({ limit: "50", ...(search ? { search } : {}) });
    const res = await ask("sarvam", f, `${SARVAM}/voices?${q}`, { headers: { "api-subscription-key": key } });
    const { data } = (await res.json()) as { data?: { voices?: { id: string; name: string; language?: string; gender?: string; status?: string }[] } };
    return (data?.voices ?? []).filter((v) => v.status !== "deleted").map((v) => ({ id: v.id, name: v.name, about: [v.gender, v.language].filter(Boolean).join(", "), cloned: true, preview: null, from: null }));
  },
};

// ── ElevenLabs ──

const eleven = () => (process.env.ELEVENLABS_URL || "https://api.elevenlabs.io").replace(/\/$/, "");
type ElevenVoice = { voice_id: string; name: string; category?: string; preview_url?: string | null; labels?: Record<string, string> | null; description?: string | null };
type LibraryVoice = { voice_id: string; public_owner_id: string; name: string; accent?: string; gender?: string; age?: string; descriptive?: string; language?: string; preview_url?: string | null };
const elevenlabs: Speech = {
  async hear(s, pcm, signal, f) {
    const form = new FormData();
    form.set("model_id", "scribe_v3");
    form.set("file_format", "pcm_s16le_16");
    form.set("file", new Blob([new Uint8Array(pcm)], { type: "application/octet-stream" }), "turn.pcm");
    form.set("language_code", s.language === "english" ? "en" : "hi");
    form.append("secondary_language_codes", s.language === "english" ? "hi" : "en");
    form.set("tag_audio_events", "false");
    const res = await ask("elevenlabs", f, `${eleven()}/v1/speech-to-text`, { method: "POST", headers: { "xi-api-key": s.key }, body: form, signal });
    return ((await res.json()) as { text?: string }).text?.trim() ?? "";
  },
  async speak(s, text, signal, f) {
    if (!s.voice) throw new VoiceProviderError("Pick a voice for ElevenLabs in Agency → AI settings → AI agents.");
    return body("elevenlabs", await ask("elevenlabs", f, `${eleven()}/v1/text-to-speech/${encodeURIComponent(s.voice)}/stream?output_format=pcm_24000`, {
      method: "POST",
      headers: { "xi-api-key": s.key, "content-type": "application/json" },
      body: JSON.stringify({ text, model_id: s.model, language_code: s.language === "english" ? "en" : "hi" }),
      signal,
    }));
  },
  async voices(key, search, f) {
    const headers = { "xi-api-key": key };
    const q = new URLSearchParams({ page_size: "100", ...(search ? { search } : {}) });
    const mine = (await (await ask("elevenlabs", f, `${eleven()}/v2/voices?${q}`, { headers })).json()) as { voices?: ElevenVoice[] };
    const library = new URLSearchParams({ page_size: "60", ...(search ? { search } : { language: "hi" }) });
    const shared = (await (await ask("elevenlabs", f, `${eleven()}/v1/shared-voices?${library}`, { headers })).json()) as { voices?: LibraryVoice[] };
    const own = (mine.voices ?? []).map((v) => ({
      id: v.voice_id,
      name: v.name,
      about: [v.labels?.gender, v.labels?.accent, v.labels?.language].filter(Boolean).join(", "),
      cloned: v.category === "cloned" || v.category === "professional",
      preview: v.preview_url ?? null,
      from: null,
    }));
    const have = new Set(own.map((v) => v.id));
    return [
      ...own.sort((a, b) => Number(b.cloned) - Number(a.cloned)),
      ...(shared.voices ?? []).filter((v) => !have.has(v.voice_id)).map((v) => ({ id: v.voice_id, name: v.name, about: [v.gender, v.age, v.accent, v.descriptive].filter(Boolean).join(", "), cloned: false, preview: v.preview_url ?? null, from: v.public_owner_id })),
    ];
  },
};

export const SPEECH: Record<SpeechProvider, Speech> = { sarvam, elevenlabs };

/** Puts a voice of ElevenLabs' public library in their account, so calls may use it. Returns the id it has there. */
export async function addElevenVoice(key: string, voice: { id: string; from: string; name: string }, f: typeof fetch = fetch): Promise<string> {
  const res = await ask("elevenlabs", f, `${eleven()}/v1/voices/add/${encodeURIComponent(voice.from)}/${encodeURIComponent(voice.id)}`, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({ new_name: voice.name.slice(0, 100) }),
  });
  return ((await res.json()) as { voice_id?: string }).voice_id ?? voice.id;
}
