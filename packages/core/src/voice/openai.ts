import { ask, wholePrompt, type VoiceAdapter } from "./adapter";

const base = () => (process.env.OPENAI_REALTIME_URL || "https://api.openai.com").replace(/\/$/, "");

/** OpenAI Realtime over WebRTC: our server makes the call with the page's offer, so no key or token reaches the browser. */
export const openaiVoice: VoiceAdapter = {
  transport: "webrtc",
  async open(s, f) {
    const session = {
      type: "realtime",
      model: s.model,
      output_modalities: ["audio"],
      instructions: wholePrompt(s),
      audio: {
        input: {
          noise_reduction: { type: "near_field" },
          transcription: { model: "gpt-transcribe", languages: s.language === "english" ? ["en"] : ["hi", "en"] },
          turn_detection: { type: "semantic_vad", eagerness: "auto", create_response: true, interrupt_response: true },
        },
        output: { voice: s.voice },
      },
      tools: s.tools.map((t) => ({ type: "function", ...t })),
      tool_choice: "auto",
    };
    const form = new FormData();
    form.append("sdp", new Blob([s.sdp ?? ""], { type: "application/sdp" }));
    form.append("session", new Blob([JSON.stringify(session)], { type: "application/json" }));
    const res = await ask("openai", f, `${base()}/v1/realtime/calls`, { method: "POST", headers: { authorization: `Bearer ${s.key}`, "OpenAI-Safety-Identifier": s.caller }, body: form });
    const ref = res.headers.get("location")?.split("/").pop() || null;
    return { connect: { kind: "webrtc", sdp: await res.text(), firstLine: s.firstLine }, ref };
  },
  async hangUp(key, ref, f) {
    await f(`${base()}/v1/realtime/calls/${encodeURIComponent(ref)}/hangup`, { method: "POST", headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
  },
};
