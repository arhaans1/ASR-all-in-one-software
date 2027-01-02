import { ask, VoiceProviderError, wholePrompt, type VoiceAdapter } from "./adapter";

const base = () => (process.env.XAI_VOICE_URL || "https://api.x.ai").replace(/\/$/, "");
const RATE = 24_000;

/** xAI's Grok Voice: the page opens a WebSocket with a token that's good for this one start (60 seconds). */
export const xaiVoice: VoiceAdapter = {
  transport: "websocket",
  async open(s, f) {
    const res = await ask("xai", f, `${base()}/v1/realtime/client_secrets`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.key}`, "content-type": "application/json" },
      body: JSON.stringify({ expires_after: { seconds: 60 } }),
    });
    const body = (await res.json().catch(() => null)) as { value?: string } | null;
    if (!body?.value) throw new VoiceProviderError("xAI sent an answer we couldn't read. Please try again.");
    const format = { type: "audio/pcm", rate: RATE };
    return {
      ref: null,
      connect: {
        kind: "xai",
        url: `${base().replace(/^http/, "ws")}/v1/realtime?model=${encodeURIComponent(s.model)}`,
        protocols: [`xai-client-secret.${body.value}`],
        firstLine: s.firstLine,
        session: {
          instructions: wholePrompt(s),
          voice: s.voice,
          turn_detection: { type: "server_vad", threshold: 0.85, silence_duration_ms: 500, prefix_padding_ms: 333 },
          audio: { input: { format, transcription: { model: "grok-transcribe" } }, output: { format } },
          tools: s.tools.map((t) => ({ type: "function", ...t })),
        },
      },
    };
  },
};
