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

export type VoiceProvider = "openai" | "xai" | "elevenlabs";
export type VoiceProviderInfo = {
  label: string;
  about: string;
  keyUrl: string;
  keyHint: string;
  models: { id: string; label: string }[];
  /** Built-in voices; empty: the voice's id is typed in. */
  voices: { id: string; label: string }[];
  defaultVoice: string;
  /** What the provider's terms ask a business to tell callers; shown to the agency next to the key. */
  disclosure: string;
  termsUrl: string;
};
const voices = (...ids: string[]) => ids.map((id) => ({ id, label: id[0]!.toUpperCase() + id.slice(1) }));

/** Another provider (Gemini Live, Sarvam…) is one entry here and one adapter in voice-providers.ts. */
export const VOICE_PROVIDERS: Record<VoiceProvider, VoiceProviderInfo> = {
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
    disclosure: "xAI's terms don't allow presenting what its AI says as coming from a human.",
    termsUrl: "https://x.ai/legal/terms-of-service-enterprise",
  },
  elevenlabs: {
    label: "ElevenLabs Agents",
    about: "The widest choice of voices, with its own Hinglish mode. Your cloned voices work too.",
    keyUrl: "https://elevenlabs.io/app/settings/api-keys",
    keyHint: "sk_…",
    models: [
      { id: "eleven_flash_v2_5", label: "Flash v2.5 (Hindi, fast)" },
      { id: "eleven_v3_conversational", label: "v3 Conversational (most expressive)" },
      { id: "eleven_v4_turbo", label: "v4 Turbo" },
    ],
    voices: [],
    defaultVoice: "",
    disclosure: "ElevenLabs requires you to tell each caller, before the call, that they're talking to AI, that ElevenLabs processes the call, and that it's recorded.",
    termsUrl: "https://elevenlabs.io/agents-terms",
  },
};
export const VOICE_PROVIDER_KEYS = Object.keys(VOICE_PROVIDERS) as VoiceProvider[];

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
export type VoiceKeyInfo = { provider: VoiceProvider; keyHint: string; model: string; voice: string; inUse: boolean };
export type AiAgentAction = { id: string; product: "voice" | "assistant" | "autopilot"; tool: string; summary: string; ok: boolean; error: string | null; person: string | null; account: string; createdAt: string };

export const BRAIN_MAX_DOCUMENTS = 30;
export const BRAIN_DOCUMENT_MAX_CHARS = 100_000;
export const BRAIN_MAX_FAQS = 100;
