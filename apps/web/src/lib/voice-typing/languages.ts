/** What voice typing can write (docs/COMM-HUB.md "Voice typing"), and the person's choice on this device. */
export type VoiceLanguage = "hinglish" | "english" | "hindi";

/** `pack`: the model file it needs. `code`: TinyASR's language code. Hindi and Hinglish share one download. */
export const VOICE_LANGUAGES: Record<VoiceLanguage, { label: string; hint: string; pack: "hindi" | "english"; code: string }> = {
  hinglish: { label: "Hinglish", hint: "Hindi and English mixed, in English letters", pack: "hindi", code: "hi" },
  english: { label: "English", hint: "English only", pack: "english", code: "en" },
  hindi: { label: "Hindi", hint: "हिन्दी, in Devanagari", pack: "hindi", code: "hi-Deva" },
};

/** Hinglish understands plain Hindi and plain English too, so a first try works whatever someone speaks. */
export const DEFAULT_VOICE_LANGUAGE: VoiceLanguage = "hinglish";

const key = (person: string) => `asr-voice-language:${person}`;

export function savedVoiceLanguage(person: string): VoiceLanguage {
  try {
    const v = localStorage.getItem(key(person));
    return v && Object.hasOwn(VOICE_LANGUAGES, v) ? (v as VoiceLanguage) : DEFAULT_VOICE_LANGUAGE;
  } catch {
    return DEFAULT_VOICE_LANGUAGE;
  }
}

export function saveVoiceLanguage(person: string, language: VoiceLanguage) {
  try {
    localStorage.setItem(key(person), language);
  } catch {
    // Storage is off in this browser: the choice lasts until the page closes.
  }
}
