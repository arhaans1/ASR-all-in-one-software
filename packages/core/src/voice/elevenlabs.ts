import { createHash } from "node:crypto";
import { BRAIN_LANGUAGES } from "../ai-brain-client";
import { ask, VoiceProviderError, type VoiceAdapter, type VoiceSession } from "./adapter";

const base = () => (process.env.ELEVENLABS_URL || "https://api.elevenlabs.io").replace(/\/$/, "");

/** What their agent is made of. The caller's own part is a variable filled in per call, so many calls can share the agent. */
function agentConfig(s: VoiceSession) {
  return {
    name: "Account Manager (ASR CRM)",
    conversation_config: {
      agent: {
        first_message: "{{first_line}}",
        language: BRAIN_LANGUAGES[s.language].code,
        ...(s.language === "hinglish" ? { hinglish_mode: true } : {}),
        prompt: {
          prompt: `${s.training}\n\n# This call\n{{call_context}}`,
          tools: s.tools.map((t) => ({ type: "client", name: t.name, description: t.description, expects_response: true, response_timeout_secs: 30, parameters: t.parameters })),
        },
      },
      asr: { provider: "scribe_realtime", user_input_audio_format: "pcm_16000" },
      tts: { model_id: s.model, voice_id: s.voice, agent_output_audio_format: "pcm_24000" },
      conversation: {
        max_duration_seconds: 3600,
        client_events: ["conversation_initiation_metadata", "ping", "audio", "interruption", "user_transcript", "agent_response", "agent_response_correction", "client_tool_call", "client_error"],
      },
    },
    platform_settings: { auth: { enable_auth: true } },
  };
}

/** ElevenLabs Agents: one agent per key, made and kept up to date by our server; the page opens it with a signed address. */
export const elevenlabsVoice: VoiceAdapter = {
  transport: "websocket",
  async open(s, f) {
    if (!s.voice) throw new VoiceProviderError("Pick a voice for ElevenLabs in Agency → AI settings → AI agents: paste its voice ID.");
    const headers = { "xi-api-key": s.key, "content-type": "application/json" };
    const body = JSON.stringify(agentConfig(s));
    const hash = createHash("sha256").update(body).digest("hex").slice(0, 32);
    let agent = s.ref.agent ?? "";
    if (agent && s.ref.hash !== hash) {
      const res = await f(`${base()}/v1/convai/agents/${encodeURIComponent(agent)}`, { method: "PATCH", headers, body, signal: AbortSignal.timeout(20_000) });
      // Deleted in their dashboard: make it again.
      if (res.status === 404) agent = "";
      else if (!res.ok) await ask("elevenlabs", async () => res, "", {});
      else await s.saveRef({ agent, hash });
    }
    if (!agent) {
      const made = (await (await ask("elevenlabs", f, `${base()}/v1/convai/agents/create`, { method: "POST", headers, body })).json()) as { agent_id?: string };
      if (!made.agent_id) throw new VoiceProviderError("ElevenLabs sent an answer we couldn't read. Please try again.");
      agent = made.agent_id;
      await s.saveRef({ agent, hash });
    }
    const signed = (await (await ask("elevenlabs", f, `${base()}/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(agent)}&include_conversation_id=true`, { headers })).json()) as { signed_url?: string };
    if (!signed.signed_url) throw new VoiceProviderError("ElevenLabs sent an answer we couldn't read. Please try again.");
    return {
      ref: new URL(signed.signed_url).searchParams.get("conversation_id"),
      connect: {
        kind: "elevenlabs",
        url: signed.signed_url,
        protocols: ["convai"],
        init: { type: "conversation_initiation_client_data", dynamic_variables: { first_line: s.firstLine, call_context: s.context } },
      },
    };
  },
};
