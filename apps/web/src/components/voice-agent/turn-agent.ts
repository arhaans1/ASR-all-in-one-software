"use client";

import { VOICE_TURN_MAX_SECONDS, type VoiceConnect, type VoiceTurnEvent } from "@asr/core/voice-agent-client";
import type { AgentClient, AgentEvents } from "./clients";
import { PcmPlayer, tapMicrophone } from "./pcm-audio";

/** Microphone frames are 50 ms. */
const RATE = 16_000;
const BEFORE = 6;
const PAUSE = 14;
const MAX_FRAMES = VOICE_TURN_MAX_SECONDS * 20 - BEFORE;

/** Hears when someone starts and stops talking, from how loud it is next to the room's own noise. */
export class TalkDetector {
  private floor = 0.004;
  private run = 0;
  private quiet = 0;
  private before: Int16Array[] = [];
  private taking: Int16Array[] | null = null;
  constructor(private readonly on: { start: () => void; stop: (frames: Int16Array[]) => void }) {}

  /** `strict`: the agent is speaking, so its echo mustn't count as the person. */
  frame(f: Int16Array, strict: boolean) {
    let sum = 0;
    for (const v of f) sum += v * v;
    const level = Math.sqrt(sum / (f.length || 1)) / 32768;
    const loud = level > Math.max(strict ? 0.022 : 0.012, this.floor * (strict ? 5 : 3));
    if (!this.taking) {
      if (!loud) this.floor += (level - this.floor) * (level < this.floor ? 0.3 : 0.02);
      this.before.push(f);
      this.run = loud ? this.run + 1 : 0;
      if (this.run < (strict ? 5 : 3)) {
        if (this.before.length > BEFORE + this.run) this.before.shift();
        return;
      }
      this.taking = this.before;
      this.before = [];
      this.quiet = 0;
      this.on.start();
      return;
    }
    this.taking.push(f);
    this.quiet = loud ? 0 : this.quiet + 1;
    if (this.quiet < PAUSE && this.taking.length < MAX_FRAMES) return;
    const all = this.taking;
    this.taking = null;
    this.run = 0;
    this.on.stop(all);
  }
}

type Turn = { stop: AbortController; audio: Int16Array[]; heard: boolean };

/** Mixed mode: what they said goes to our server when they pause, and the answer's sound comes back as it's made. */
export class TurnAgent implements AgentClient {
  private readonly player: PcmPlayer;
  private stopMic: (() => void) | null = null;
  private over = false;
  private turn: Turn | null = null;
  /** Said before the last words were written down: part of the same sentence. */
  private carried: Int16Array[] = [];
  private cut = false;
  private note = "";
  private failed = 0;
  private n = 0;
  private readonly lines: { who: "agent" | "person"; text: string }[] = [];
  /** The agent's answer being spoken, and when each sentence is heard. */
  private answering: { key: string; line: { who: "agent"; text: string }; parts: { text: string; at: number | null }[] } | null = null;
  private readonly talk = new TalkDetector({ start: () => this.interrupt(), stop: (f) => void this.say(f) });

  constructor(private readonly ctx: AudioContext, private readonly mic: MediaStream, private readonly on: AgentEvents, private readonly callId: string) {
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
  async open(c: VoiceConnect) {
    if (c.kind !== "turns") throw new Error("wrong kind");
    const stop = await tapMicrophone(this.ctx, this.mic, RATE, (b) => this.talk.frame(new Int16Array(b), this.player.speaking));
    if (this.over) return stop();
    this.stopMic = stop;
    this.on.ready();
    void this.say(null);
  }

  /** They started talking: the agent stops, and remembers only what was heard of its answer. */
  private interrupt() {
    const t = this.turn;
    if (t) {
      t.stop.abort();
      if (!t.heard) this.carried = t.audio;
      this.turn = null;
    }
    const a = this.answering;
    if (a && this.player.speaking) {
      const now = this.ctx.currentTime;
      const said = a.parts.filter((p) => p.at !== null && p.at <= now).map((p) => p.text);
      this.cut = said.length < a.parts.length || this.cut || this.player.nextAt > now + 0.3;
      a.line.text = said.join(" ");
      this.on.line(a.key, "agent", a.line.text);
    }
    this.answering = null;
    this.player.flush();
  }

  private async say(frames: Int16Array[] | null) {
    if (this.over) return;
    const audio = [...this.carried, ...(frames ?? [])].slice(-VOICE_TURN_MAX_SECONDS * 20);
    this.carried = [];
    const t: Turn = { stop: new AbortController(), audio, heard: false };
    this.turn = t;
    const form = new FormData();
    form.set("turn", JSON.stringify({ callId: this.callId, lines: this.lines.filter((l) => l.text).slice(-60), hint: this.note, cut: this.cut }));
    if (frames) form.set("audio", new Blob(audio as BlobPart[], { type: "application/octet-stream" }), "turn.pcm");
    let problem: string | null = null;
    try {
      const res = await fetch("/api/voice-agent/turn", { method: "POST", body: form, signal: t.stop.signal });
      if (!res.ok || !res.body) throw new Error(String(res.status));
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (this.turn !== t) return;
        rest += value ?? "";
        const rows = rest.split("\n");
        rest = rows.pop()!;
        for (const row of rows) if (row) problem = this.take(t, JSON.parse(row) as VoiceTurnEvent) ?? problem;
        if (done) break;
      }
    } catch {
      if (this.turn !== t) return;
      problem ??= "The call was cut off. Please try again.";
    }
    this.turn = null;
    this.failed = problem ? this.failed + 1 : 0;
    // Once is bad luck: they say it again. The first line not coming, or twice in a row, is a broken line.
    if (problem && (!frames || this.failed > 1)) {
      this.release();
      this.on.ended("failed", problem);
    }
  }

  private take(t: Turn, e: VoiceTurnEvent): string | null {
    switch (e.t) {
      case "heard":
        t.heard = true;
        this.note = "";
        this.cut = false;
        if (e.text) {
          this.lines.push({ who: "person", text: e.text });
          this.on.line(`p${++this.n}`, "person", e.text);
        }
        break;
      case "say":
        if (!this.answering) {
          this.answering = { key: `a${++this.n}`, line: { who: "agent", text: "" }, parts: [] };
          this.lines.push(this.answering.line);
        }
        this.answering.parts.push({ text: e.text, at: null });
        this.answering.line.text = this.answering.parts.map((p) => p.text).join(" ");
        this.on.line(this.answering.key, "agent", this.answering.line.text);
        break;
      case "audio": {
        const part = this.answering?.parts.at(-1);
        if (part) part.at ??= this.player.nextAt;
        this.player.push(e.d);
        break;
      }
      case "bye":
        this.on.bye();
        break;
      case "hand_off":
        this.on.bye(e.to);
        break;
      case "error":
        return e.message;
    }
    return null;
  }

  /** Its tools ran on our server already. */
  answer() {}
  hint(text: string) {
    this.note = text;
  }
  private release() {
    this.over = true;
    this.turn?.stop.abort();
    this.turn = null;
    this.stopMic?.();
    this.stopMic = null;
    this.player.flush();
  }
  close() {
    this.release();
  }
}
