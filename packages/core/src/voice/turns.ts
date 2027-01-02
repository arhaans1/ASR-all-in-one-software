import type { VoiceAdapter } from "./adapter";

/** Mixed mode: nothing to open at a provider. Each turn goes through our server, where the keys stay (voice-turns.ts). */
export const turnsVoice: VoiceAdapter = { transport: "turns", open: async () => ({ connect: { kind: "turns" }, ref: null }) };
