import type { VoiceProvider } from "../ai-brain-client";
import type { VoiceAdapter } from "./adapter";
import { elevenlabsVoice } from "./elevenlabs";
import { geminiVoice } from "./gemini";
import { openaiVoice } from "./openai";
import { turnsVoice } from "./turns";
import { xaiVoice } from "./xai";

const ADAPTERS: Record<VoiceProvider, VoiceAdapter> = { sarvam: turnsVoice, elevenlabs: elevenlabsVoice, gemini: geminiVoice, openai: openaiVoice, xai: xaiVoice };
/** `mind`: another model does the thinking, so the provider only hears and speaks. */
export const voiceAdapter = (key: { provider: VoiceProvider; mind: string }): VoiceAdapter => (key.mind ? turnsVoice : ADAPTERS[key.provider]);
