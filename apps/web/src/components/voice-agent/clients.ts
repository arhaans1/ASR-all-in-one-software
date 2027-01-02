"use client";

import type { VoiceConnect, VoiceHandOff } from "@asr/core/voice-agent-client";
import { PcmPlayer, tapMicrophone, toBase64 } from "./pcm-audio";

/**
 * The page's end of a call with the voice Account Manager, one client per way of connecting (docs/VOICE-AGENT.md
 * "Providers"). Each says the same things to the call screen, whatever the provider's own messages look like.
 */
export type AgentEvents = {
  /** The line is open and the agent is about to speak. */
  ready: () => void;
  /** Something said; the same key again replaces it. */
  line: (key: string, who: "agent" | "person", text: string) => void;
  tool: (id: string, name: string, args: Record<string, unknown>) => void;
  /** It said goodbye (mixed mode runs its tools on our server): hang up once it has finished speaking, and ring `to` if it's handing the call over. */
  bye: (to?: VoiceHandOff) => void;
  ended: (why: "closed" | "failed", message?: string) => void;
};
export interface AgentClient {
  /** What the agent's voice sounds like, for the speaker and the recording. */
  readonly voice: MediaStream;
  readonly speaking: boolean;
  /** WebRTC: the offer our server connects with. */
  offer(): Promise<string | null>;
  open(connect: VoiceConnect): Promise<void>;
  /** Every tool of one turn has answered: `quiet` (the call is ending) asks for no more words. */
  answer(id: string, text: string, ok: boolean, quiet: boolean): void;
  /** Something the agent should know, like the time running out. */
  hint(text: string): void;
  close(): void;
}

type RealtimeEvent = {
  type: string; item_id?: string; transcript?: string; delta?: string; call_id?: string; name?: string; arguments?: string;
  response?: { status?: string; output?: { type: string; call_id?: string; name?: string; arguments?: string }[] };
  error?: { message?: string };
};
const parse = (s: string | undefined): Record<string, unknown> => {
  try {
    const v: unknown = JSON.parse(s || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** The messages OpenAI's Realtime and xAI's voice API share. */
class RealtimeTalk {
  private readonly said = new Map<string, string>();
  private readonly asked = new Map<string, { name: string; args: string }>();
  private waiting = new Set<string>();
  private quiet = false;
  constructor(private readonly send: (m: unknown) => void, private readonly on: AgentEvents, private readonly flush: () => void) {}

  begin(firstLine: string) {
    this.send({ type: "response.create", response: { instructions: `The call just connected. Say this now, naturally and word for word, then wait for them: "${firstLine}"` } });
  }
  answer(id: string, text: string, quiet: boolean) {
    this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: id, output: text } });
    this.waiting.delete(id);
    this.quiet ||= quiet;
    if (!this.waiting.size && !this.quiet) this.send({ type: "response.create" });
  }
  hint(text: string) {
    this.send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text }] } });
  }
  take(e: RealtimeEvent) {
    switch (e.type) {
      case "input_audio_buffer.speech_started":
        this.flush();
        // Its words come later than the answer to them: this keeps their place.
        if (e.item_id) this.on.line(e.item_id, "person", "");
        break;
      case "conversation.item.input_audio_transcription.updated":
      case "conversation.item.input_audio_transcription.completed":
        if (e.item_id && e.transcript) this.on.line(e.item_id, "person", e.transcript);
        break;
      case "response.output_audio_transcript.delta":
        if (!e.item_id || !e.delta) break;
        this.said.set(e.item_id, (this.said.get(e.item_id) ?? "") + e.delta);
        this.on.line(e.item_id, "agent", this.said.get(e.item_id)!);
        break;
      case "response.output_audio_transcript.done":
        if (e.item_id && e.transcript) this.on.line(e.item_id, "agent", e.transcript);
        break;
      case "response.function_call_arguments.done":
        if (e.call_id && e.name) this.asked.set(e.call_id, { name: e.name, args: e.arguments ?? "" });
        break;
      case "response.done": {
        const calls = new Map(this.asked);
        this.asked.clear();
        for (const o of e.response?.output ?? []) if (o.type === "function_call" && o.call_id && o.name) calls.set(o.call_id, { name: o.name, args: o.arguments ?? "" });
        // Cut off by the caller: nothing it was about to do counts.
        if (e.response?.status && e.response.status !== "completed") break;
        this.waiting = new Set([...this.waiting, ...calls.keys()]);
        for (const [id, c] of calls) this.on.tool(id, c.name, parse(c.args));
        break;
      }
      case "error":
        console.warn("voice agent", e.error?.message);
    }
  }
}

/** OpenAI Realtime: sound over WebRTC, messages on a data channel. */
export class WebRtcAgent implements AgentClient {
  readonly voice = new MediaStream();
  speaking = false;
  private readonly pc = new RTCPeerConnection();
  private readonly channel = this.pc.createDataChannel("oai-events");
  private readonly talk: RealtimeTalk;
  private over = false;
  private firstLine = "";
  constructor(mic: MediaStream, private readonly on: AgentEvents) {
    for (const t of mic.getAudioTracks()) this.pc.addTrack(t, mic);
    this.pc.ontrack = (e) => this.voice.addTrack(e.track);
    this.talk = new RealtimeTalk((m) => this.channel.readyState === "open" && this.channel.send(JSON.stringify(m)), on, () => undefined);
    this.channel.onmessage = (e: MessageEvent<string>) => {
      const m = parse(e.data) as RealtimeEvent;
      if (m.type === "output_audio_buffer.started") this.speaking = true;
      if (m.type === "output_audio_buffer.stopped" || m.type === "output_audio_buffer.cleared") this.speaking = false;
      this.talk.take(m);
    };
    this.channel.onopen = () => {
      on.ready();
      this.talk.begin(this.firstLine);
    };
    this.channel.onclose = () => this.finish("closed");
    this.pc.onconnectionstatechange = () => this.pc.connectionState === "failed" && this.finish("failed");
  }
  private finish(why: "closed" | "failed") {
    if (this.over) return;
    this.over = true;
    this.on.ended(why);
  }
  async offer() {
    await this.pc.setLocalDescription(await this.pc.createOffer());
    // The provider answers from a public address, so the first addresses found are enough.
    if (this.pc.iceGatheringState !== "complete")
      await new Promise<void>((done) => {
        const t = setTimeout(done, 1500);
        this.pc.addEventListener("icegatheringstatechange", () => this.pc.iceGatheringState === "complete" && (clearTimeout(t), done()));
      });
    return this.pc.localDescription!.sdp;
  }
  async open(c: VoiceConnect) {
    if (c.kind !== "webrtc") throw new Error("wrong kind");
    this.firstLine = c.firstLine;
    await this.pc.setRemoteDescription({ type: "answer", sdp: c.sdp });
  }
  answer(id: string, text: string, _ok: boolean, quiet: boolean) {
    this.talk.answer(id, text, quiet);
  }
  hint(text: string) {
    this.talk.hint(text);
  }
  close() {
    this.over = true;
    this.channel.close();
    this.pc.close();
  }
}

/** Providers over a WebSocket: xAI, ElevenLabs and Gemini Live. */
export class SocketAgent implements AgentClient {
  private readonly player: PcmPlayer;
  private ws: WebSocket | null = null;
  private stopMic: (() => void) | null = null;
  private talk: RealtimeTalk | null = null;
  private kind: "xai" | "elevenlabs" | "gemini" = "xai";
  private firstLine = "";
  private over = false;
  private live = false;
  private n = 0;
  /** ElevenLabs: sound up to this event was cut off. */
  private dropped = -1;
  /** Gemini: the lines being said now, and the names of the tools it waits for. */
  private said = { agent: { key: "a0", text: "" }, person: { key: "p0", text: "" } };
  private readonly tools = new Map<string, string>();
  constructor(private readonly ctx: AudioContext, private readonly mic: MediaStream, private readonly on: AgentEvents) {
    this.player = new PcmPlayer(ctx, 24_000);
  }
  get voice() {
    return this.player.stream;
  }
  get speaking() {
    return this.player.speaking;
  }
  async offer() {
    return null;
  }
  private send(m: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }
  private async listen(rate: number) {
    if (this.stopMic || this.over) return;
    const stop = await tapMicrophone(this.ctx, this.mic, rate, (samples) => {
      const b64 = toBase64(samples);
      this.send(this.kind === "xai" ? { type: "input_audio_buffer.append", audio: b64 } : this.kind === "gemini" ? { realtimeInput: { audio: { data: b64, mimeType: `audio/pcm;rate=${rate}` } } } : { user_audio_chunk: b64 });
    });
    if (this.over) stop();
    else this.stopMic = stop;
  }
  async open(c: VoiceConnect) {
    if (c.kind === "webrtc" || c.kind === "turns") throw new Error("wrong kind");
    this.kind = c.kind;
    if (c.kind === "gemini") this.firstLine = c.firstLine;
    if (c.kind === "xai") {
      this.firstLine = c.firstLine;
      this.talk = new RealtimeTalk((m) => this.send(m), this.on, () => this.player.flush());
    }
    const ws = new WebSocket(c.url, c.protocols);
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      const m = parse(typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data));
      if (c.kind === "gemini") this.takeGemini(m as GeminiEvent);
      else if (c.kind === "xai") this.takeXai(m as RealtimeEvent, c.session);
      else this.takeEleven(m as ElevenEvent);
    };
    ws.onclose = () => {
      if (this.over) return;
      this.over = true;
      this.release();
      this.on.ended(this.live ? "closed" : "failed");
    };
    await new Promise<void>((done, fail) => {
      ws.onopen = () => {
        if (c.kind === "elevenlabs") this.send(c.init);
        if (c.kind === "gemini") this.send({ setup: c.setup });
        done();
      };
      ws.onerror = () => fail(new Error("the line didn't open"));
    });
  }
  private async begin(rate: number, first?: () => void) {
    if (this.live) return;
    this.live = true;
    try {
      await this.listen(rate);
    } catch {
      return this.ws?.close();
    }
    this.on.ready();
    first?.();
  }
  private takeXai(m: RealtimeEvent, session: Record<string, unknown>) {
    if (m.type === "session.created" || m.type === "conversation.created") {
      if (!this.live && m.type === "session.created") this.send({ type: "session.update", session });
    } else if (m.type === "session.updated") void this.begin(24_000, () => this.talk!.begin(this.firstLine));
    else if (m.type === "response.output_audio.delta") m.delta && this.player.push(m.delta);
    else this.talk!.take(m);
  }
  private takeEleven(m: ElevenEvent) {
    switch (m.type) {
      case "conversation_initiation_metadata": {
        const meta = m.conversation_initiation_metadata_event;
        const rate = (f: string | undefined, or: number) => Number(/^pcm_(\d+)$/.exec(f ?? "")?.[1]) || or;
        this.player.rate = rate(meta?.agent_output_audio_format, 24_000);
        void this.begin(rate(meta?.user_input_audio_format, 16_000));
        break;
      }
      case "ping":
        this.send({ type: "pong", event_id: m.ping_event?.event_id });
        break;
      case "audio":
        if (m.audio_event?.audio_base_64 && (m.audio_event.event_id ?? 0) > this.dropped) this.player.push(m.audio_event.audio_base_64);
        break;
      case "interruption":
        this.dropped = m.interruption_event?.event_id ?? this.dropped;
        this.player.flush();
        break;
      case "user_transcript":
        if (m.user_transcription_event?.user_transcript) this.on.line(`p${++this.n}`, "person", m.user_transcription_event.user_transcript);
        break;
      case "agent_response":
        if (m.agent_response_event?.agent_response) this.on.line(`a${++this.n}`, "agent", m.agent_response_event.agent_response);
        break;
      case "client_tool_call": {
        const t = m.client_tool_call;
        if (t) this.on.tool(t.tool_call_id, t.tool_name, t.parameters ?? {});
      }
    }
  }
  /** Its words come in pieces; a new turn starts a new line. */
  private gemini(who: "agent" | "person", piece: string | undefined) {
    if (!piece) return;
    const line = this.said[who];
    line.text += piece;
    this.on.line(line.key, who, line.text.trim());
    // The other side's next words are a new line.
    const other = who === "agent" ? "person" : "agent";
    if (this.said[other].text) this.said[other] = { key: `${other[0]}${++this.n}`, text: "" };
  }
  private takeGemini(m: GeminiEvent) {
    if (m.setupComplete) void this.begin(16_000, () => this.send({ realtimeInput: { text: `The call just connected. Say this now, naturally and word for word, then wait for them: "${this.firstLine}"` } }));
    const s = m.serverContent;
    if (s?.interrupted) this.player.flush();
    this.gemini("person", s?.inputTranscription?.text);
    for (const p of s?.modelTurn?.parts ?? []) if (p.inlineData?.data) this.player.push(p.inlineData.data);
    this.gemini("agent", s?.outputTranscription?.text);
    for (const t of m.toolCall?.functionCalls ?? []) {
      this.tools.set(t.id, t.name);
      this.on.tool(t.id, t.name, t.args ?? {});
    }
  }
  answer(id: string, text: string, ok: boolean, quiet: boolean) {
    if (this.talk) this.talk.answer(id, text, quiet);
    else if (this.kind === "gemini") this.send({ toolResponse: { functionResponses: [{ id, name: this.tools.get(id) ?? "", response: ok ? { output: text } : { error: text } }] } });
    else this.send({ type: "client_tool_result", tool_call_id: id, result: text, is_error: !ok });
  }
  hint(text: string) {
    if (this.talk) this.talk.hint(text);
    else if (this.kind === "gemini") this.send({ realtimeInput: { text: `(Note from the app, not from them: ${text})` } });
    else this.send({ type: "contextual_update", text });
  }
  private release() {
    this.stopMic?.();
    this.stopMic = null;
    this.player.flush();
  }
  close() {
    this.over = true;
    this.release();
    this.ws?.close();
  }
}
type ElevenEvent = {
  type: string;
  conversation_initiation_metadata_event?: { agent_output_audio_format?: string; user_input_audio_format?: string };
  ping_event?: { event_id?: number };
  audio_event?: { audio_base_64?: string; event_id?: number };
  interruption_event?: { event_id?: number };
  user_transcription_event?: { user_transcript?: string };
  agent_response_event?: { agent_response?: string };
  client_tool_call?: { tool_name: string; tool_call_id: string; parameters?: Record<string, unknown> };
};
type GeminiEvent = {
  setupComplete?: unknown;
  serverContent?: { interrupted?: boolean; inputTranscription?: { text?: string }; outputTranscription?: { text?: string }; modelTurn?: { parts?: { inlineData?: { data?: string } }[] } };
  toolCall?: { functionCalls?: { id: string; name: string; args?: Record<string, unknown> }[] };
};
