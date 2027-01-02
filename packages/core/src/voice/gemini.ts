import { ask, VoiceProviderError, wholePrompt, type VoiceAdapter, type VoiceSession } from "./adapter";

const API = "https://generativelanguage.googleapis.com/v1beta";
const TYPES = { string: "STRING", number: "NUMBER", integer: "INTEGER", boolean: "BOOLEAN" } as const;

function setup(s: VoiceSession) {
  const functionDeclarations = s.tools.map((t) => ({
    name: t.name,
    description: t.description,
    ...(Object.keys(t.parameters.properties).length
      ? { parameters: { type: "OBJECT", properties: Object.fromEntries(Object.entries(t.parameters.properties).map(([k, v]) => [k, { ...v, type: TYPES[v.type] }])), required: t.parameters.required } }
      : {}),
  }));
  return {
    model: `models/${s.model}`,
    generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: s.voice } } } },
    systemInstruction: { parts: [{ text: wholePrompt(s) }] },
    ...(functionDeclarations.length ? { tools: [{ functionDeclarations }] } : {}),
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    contextWindowCompression: { slidingWindow: {} },
  };
}

/** Google Gemini Live: a one-time token with the whole session locked in it; the page opens the socket with that. */
export const geminiVoice: VoiceAdapter = {
  transport: "websocket",
  async open(s, f) {
    const now = Date.now();
    const res = await ask("gemini", f, `${API}/auth_tokens`, {
      method: "POST",
      headers: { "x-goog-api-key": s.key, "content-type": "application/json" },
      body: JSON.stringify({ uses: 1, newSessionExpireTime: new Date(now + 60_000).toISOString(), expireTime: new Date(now + (s.maxSeconds + 120) * 1000).toISOString(), bidiGenerateContentSetup: setup(s) }),
    });
    const { name } = (await res.json()) as { name?: string };
    if (!name) throw new VoiceProviderError("Google Gemini sent an answer we couldn't read. Please try again.");
    return {
      ref: null,
      connect: {
        kind: "gemini",
        url: `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(name)}`,
        protocols: [],
        // The rest comes from the token; only the model has to be said again.
        setup: { model: `models/${s.model}` },
        firstLine: s.firstLine,
      },
    };
  },
};
