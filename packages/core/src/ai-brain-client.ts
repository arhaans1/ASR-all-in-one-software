/** The AI brain's shapes and choices (docs/AI-BRAIN.md), safe for the browser. */

export const AI_AGENT_PRODUCTS = {
  voice: { label: "Voice Account Manager", about: "Answers clients' calls in the Client Hub, trained by your agency." },
  assistant: { label: "Assistant", about: "A chat where a client account's people ask for things and it does them, trained on that business." },
} as const;
export type AiAgentProduct = keyof typeof AI_AGENT_PRODUCTS;
export const AI_AGENT_PRODUCT_KEYS = Object.keys(AI_AGENT_PRODUCTS) as AiAgentProduct[];

export const BRAIN_LANGUAGES = {
  hinglish: { label: "Hinglish (Hindi and English mixed)", code: "hi" },
  hindi: { label: "Hindi", code: "hi" },
  english: { label: "English", code: "en" },
} as const;
export type BrainLanguage = keyof typeof BRAIN_LANGUAGES;

export const DEFAULT_MANAGER_NAME = "Account Manager";
export const DEFAULT_ASSISTANT_NAME = "Assistant";

export type VoiceProvider = "sarvam" | "elevenlabs" | "gemini" | "openai" | "xai";
export type VoiceProviderInfo = {
  label: string;
  about: string;
  keyUrl: string;
  keyHint: string;
  models: { id: string; label: string }[];
  /** Built-in voices; empty: picked from the account there. */
  voices: { id: string; label: string }[];
  defaultVoice: string;
  /** Voices of their account there (cloned ones too) can be listed with the saved key. */
  accountVoices: boolean;
  /** Who thinks when nothing else is picked; null: always the provider itself, no mixing (docs/VOICE-AGENT.md "Mixed mode"). */
  ownMind: string | null;
  /** What the provider's terms ask a business to tell callers; shown to the agency next to the key. */
  disclosure: string;
  termsUrl: string;
};
const voices = (...ids: string[]) => ids.map((id) => ({ id, label: id[0]!.toUpperCase() + id.slice(1) }));
const SARVAM_STYLE: Record<string, string> = { enhi: "Hinglish", hi: "Hindi", en: "Indian English" };
/** Sarvam's names say it all: ishita_enhi_customer is Ishita, Hinglish, customer care. */
const sarvamVoices = (...ids: string[]) =>
  ids.map((id) => {
    const [name, lang, ...style] = id.split("_");
    return { id, label: `${name![0]!.toUpperCase()}${name!.slice(1)}, ${SARVAM_STYLE[lang!] ?? lang}${style.length ? ` (${style.join(" ").replace("customer", "customer care")})` : ""}` };
  });

/** In the order they're offered: the most natural Indian voices first. Another provider is one entry here and one adapter in voice/. */
export const VOICE_PROVIDERS: Record<VoiceProvider, VoiceProviderInfo> = {
  sarvam: {
    label: "Sarvam AI",
    about: "Made in India for Hindi, Hinglish and Indian English. The most natural Hinglish; one key does everything.",
    keyUrl: "https://dashboard.sarvam.ai",
    keyHint: "sk_…",
    models: [{ id: "bulbul:v4-flash", label: "Bulbul v4 Flash" }],
    voices: sarvamVoices(
      "ishita_enhi_customer", "ishita_enhi_customer_expressive", "ishita_enhi_companion", "shalini_enhi_customer", "shalini_enhi_companion", "simran_enhi_customer", "simran_enhi_companion", "sanchita_enhi_companion",
      "shubh_enhi_companion", "sunny_enhi_customer", "ritu_hi_customer_warm", "ritu_hi_conversation", "kavya_hi_conversational", "shreya_hi_conversational", "ratan_hi_customer_expressive", "shubh_hi_customer",
      "aditya_hi_conversational", "kabir_hi_conversational", "ishita_en_customer", "neha_en_customer", "simran_en_conversation", "dev_en_conversational",
    ),
    defaultVoice: "ishita_enhi_customer",
    accountVoices: true,
    ownMind: "Sarvam’s own model (no other key needed)",
    disclosure: "Check Sarvam's terms for what callers must be told about an AI voice.",
    termsUrl: "https://www.sarvam.ai/terms-of-service",
  },
  elevenlabs: {
    label: "ElevenLabs",
    about: "The widest choice of voices, Indian ones included, and your own cloned voice. Has its own Hinglish mode.",
    keyUrl: "https://elevenlabs.io/app/settings/api-keys",
    keyHint: "sk_…",
    models: [
      { id: "eleven_flash_v2_5", label: "Flash v2.5 (Hindi, fast)" },
      { id: "eleven_v3_conversational", label: "v3 Conversational (most expressive)" },
      { id: "eleven_v4_turbo", label: "v4 Turbo" },
    ],
    voices: [],
    defaultVoice: "",
    accountVoices: true,
    ownMind: "ElevenLabs Agents (no other key needed)",
    disclosure: "ElevenLabs requires you to tell each caller, before the call, that they're talking to AI, that ElevenLabs processes the call, and that it's recorded.",
    termsUrl: "https://elevenlabs.io/agents-terms",
  },
  gemini: {
    label: "Google Gemini Live",
    about: "Fast, many languages. Its voices don't have a natural Indian accent.",
    keyUrl: "https://aistudio.google.com/apikey",
    keyHint: "AIza…",
    models: [
      { id: "gemini-live-1", label: "Gemini Live 1 (paid keys)" },
      { id: "gemini-4-live", label: "Gemini 4 Live (free keys too)" },
    ],
    voices: voices("Fola", "Kore", "Aoede", "Leda", "Zephyr", "Puck", "Charon", "Orus"),
    defaultVoice: "Fola",
    accountVoices: false,
    ownMind: null,
    disclosure: "Check Google's Gemini API terms for what callers must be told about an AI voice.",
    termsUrl: "https://ai.google.dev/gemini-api/terms",
  },
  openai: {
    label: "OpenAI Realtime",
    about: "Fast and natural, speaks Hindi and English.",
    keyUrl: "https://platform.openai.com/api-keys",
    keyHint: "sk-…",
    models: [
      { id: "gpt-realtime-2.1", label: "GPT Realtime 2.1" },
      { id: "gpt-realtime-2.1-mini", label: "GPT Realtime 2.1 mini (cheaper)" },
    ],
    voices: voices("marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"),
    defaultVoice: "marin",
    accountVoices: false,
    ownMind: null,
    disclosure: "OpenAI asks businesses to make clear to callers that they're talking to AI, unless it's already obvious.",
    termsUrl: "https://openai.com/policies/usage-policies",
  },
  xai: {
    label: "xAI Grok Voice",
    about: "Replies in the caller's language, Hindi included.",
    keyUrl: "https://console.x.ai",
    keyHint: "xai-…",
    models: [{ id: "grok-voice-latest", label: "Grok Voice (latest)" }],
    voices: voices("eve", "ara", "rex", "sal", "leo", "carina"),
    defaultVoice: "eve",
    accountVoices: false,
    ownMind: null,
    disclosure: "xAI's terms don't allow presenting what its AI says as coming from a human.",
    termsUrl: "https://x.ai/legal/terms-of-service-enterprise",
  },
};
export const VOICE_PROVIDER_KEYS = Object.keys(VOICE_PROVIDERS) as VoiceProvider[];

/** Voice providers whose key in AI settings can do the voice too (app.ai_voice_key_use_saved). */
export const VOICE_ON_SAVED_KEY: readonly VoiceProvider[] = ["xai"];

/** Long answers the training pages ask for, in order: field, its label and what to write. */
export const BRAIN_TEXTS = [
  { key: "speakingStyle", label: "Speaking style", hint: "Warm or formal, short or detailed, how it addresses people (aap, ji, first name).", max: 4000 },
  { key: "naturalTips", label: "How to sound natural", hint: "Small habits: brief pauses, “haan ji”, “got it”, one question at a time, never reading out lists.", max: 4000 },
  { key: "culture", label: "Company culture", hint: "What you stand for and how you treat people.", max: 4000 },
  { key: "brandVoice", label: "Brand voice", hint: "Words you use, words you avoid, the feeling people should be left with.", max: 4000 },
  { key: "businessInfo", label: "Business information", hint: "What you do, who you help, services, process, hours, address, links.", max: 20000 },
  { key: "offers", label: "Offers and prices", hint: "What you sell, what's included, prices and terms.", max: 20000 },
  { key: "dos", label: "Always do", hint: "One per line, like: confirm the date and time before booking.", max: 4000 },
  { key: "donts", label: "Never do", hint: "One per line, like: never promise results or refunds.", max: 4000 },
  { key: "phrases", label: "Example phrases", hint: "Lines in your own words that it should sound like.", max: 4000 },
] as const;
export type BrainTextKey = (typeof BRAIN_TEXTS)[number]["key"];

export type BrainFaq = { q: string; a: string };
export type BrainSettings = Record<BrainTextKey, string> & {
  displayName: string;
  avatarUrl: string;
  personaName: string;
  language: BrainLanguage;
  greeting: string;
  callNotice: string;
  faqs: BrainFaq[];
  maxCallMinutes: number;
  monthlyMinutes: number | null;
};
export type BrainDocument = { id: string; title: string; characters: number; fromLibrary: boolean; createdAt: string };
export type VoiceKeyInfo = { provider: VoiceProvider; keyHint: string; model: string; voice: string; mind: string; mindModel: string; savedKey: boolean; inUse: boolean };
/** An AI connection with a key saved in AI settings. */
export type SavedAiKey = { provider: string; keyHint: string };
/** A voice of the account at the provider, or of its public library (`from`: whose it is, needed to add it). */
export type ProviderVoice = { id: string; name: string; about: string; cloned: boolean; preview: string | null; from: string | null };
export type AiAgentAction = { id: string; product: "voice" | "assistant" | "autopilot"; tool: string; summary: string; ok: boolean; error: string | null; person: string | null; account: string; createdAt: string };

export const BRAIN_MAX_DOCUMENTS = 30;
export const BRAIN_DOCUMENT_MAX_CHARS = 100_000;
export const BRAIN_MAX_FAQS = 100;
