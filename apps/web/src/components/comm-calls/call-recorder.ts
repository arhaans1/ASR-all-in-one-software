"use client";

import { CALL_RECORDING_BITRATE, CALL_RECORDING_SLICE_MS, CALL_RECORDING_TYPES, type CallRecordingState } from "@asr/core/comm-calls-client";
import { useEffect, useRef, useState } from "react";
import { sharedAudio } from "./call-audio";
import type { ScreenRecording } from "./call-screen";

/**
 * Recording a client call (docs/COMM-HUB.md "Call recordings"), on the page of one of the agency's people on it: this
 * page's microphone and everyone's voices mixed into one track, recorded in slices, each sent to the private bucket as
 * soon as it's made. A closed tab or a lost connection so costs the last slice at most; the server puts together
 * whatever arrived. /api/comm-calls/recordings decides who may record, and says when to stop.
 */

const API = "/api/comm-calls/recordings";
async function ask<T>(body: unknown, keepalive = false): Promise<T | null> {
  const res = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive });
  if (res.status === 403) return null;
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}
type Next = { on: boolean; stop: boolean; url: string | null };

export const recordingType = () => (typeof MediaRecorder === "undefined" ? null : (CALL_RECORDING_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null));
/** Parts that can't be sent are tried again for this long; the server has closed the recording by then. */
const GIVE_UP_MS = 4 * 60_000;

export class CallRecorder {
  id: string | null = null;
  /** The server has told this page about its own recording at least once. */
  seen = false;
  private readonly session = crypto.randomUUID();
  private readonly type: string;
  private readonly ctx: AudioContext;
  private readonly out: MediaStreamAudioDestinationNode;
  private readonly inputs = new Map<MediaStream, MediaStreamAudioSourceNode>();
  private media: MediaRecorder | null = null;
  private queue: { blob: Blob; durationMs: number }[] = [];
  private part = 0;
  private url: string | null = null;
  private pumping = false;
  private ended = false;
  /** The recorder has handed over its last sound. */
  private flushed = false;
  private manual = false;
  private startedAt = 0;

  constructor(ctx: AudioContext, type: string, private readonly onOver: () => void) {
    this.ctx = ctx;
    this.type = type;
    this.out = ctx.createMediaStreamDestination();
  }

  /** People come and go: each one's sound goes in once, and out again when they leave. */
  mix(streams: (MediaStream | null)[]) {
    if (this.ended) return;
    const now = new Set(streams.filter((s): s is MediaStream => !!s?.getAudioTracks().length));
    for (const [stream, node] of this.inputs) {
      if (now.has(stream)) continue;
      node.disconnect();
      this.inputs.delete(stream);
    }
    for (const stream of now) {
      if (this.inputs.has(stream)) continue;
      const node = this.ctx.createMediaStreamSource(stream);
      node.connect(this.out);
      this.inputs.set(stream, node);
    }
  }

  /** False when it shouldn't be recorded here (another page already does). */
  async start(callId: string, auto: boolean, voice = false): Promise<boolean> {
    const r = await ask<{ id: string | null; url: string | null }>({ op: "start", callId, session: this.session, mime: this.type.split(";")[0], auto, ...(voice ? { voice } : {}) });
    if (!r?.id) return false;
    this.id = r.id;
    this.url = r.url;
    // The call ended while asking.
    if (this.ended) return void this.pump(), false;
    const media = new MediaRecorder(this.out.stream, { mimeType: this.type, audioBitsPerSecond: CALL_RECORDING_BITRATE });
    media.ondataavailable = (e) => {
      if (e.data.size) this.queue.push({ blob: e.data, durationMs: Math.round(performance.now() - this.startedAt) });
      void this.pump();
    };
    media.onstop = () => {
      this.flushed = true;
      this.release();
      void this.pump();
    };
    this.startedAt = performance.now();
    media.start(CALL_RECORDING_SLICE_MS);
    this.media = media;
    return true;
  }

  /** Ends it here; what's recorded still goes out. */
  stop(manual: boolean) {
    if (this.ended) return;
    this.ended = true;
    this.manual = manual;
    if (this.media && this.media.state !== "inactive") this.media.stop();
    else this.release();
  }

  /** The page is closing: the parts that got there are put together without waiting for more. */
  abandon() {
    this.ended = true;
    if (this.id) void ask({ op: "finish", id: this.id, session: this.session, manual: false }, true).catch(() => undefined);
  }

  private release() {
    for (const node of this.inputs.values()) node.disconnect();
    this.inputs.clear();
    this.out.disconnect();
  }

  private async send(blob: Blob, durationMs: number): Promise<Next | null> {
    // Its address may be old, or missing after a failed step: ask for it again.
    if (!this.url) {
      const again = await ask<Next>({ op: "part", id: this.id, session: this.session, stored: null, next: this.part });
      if (!again?.on || !again.url) return again;
      this.url = again.url;
    }
    const url = this.url;
    this.url = null;
    const res = await fetch(url, { method: "PUT", headers: { "content-type": this.type.split(";")[0]!, "x-upsert": "false" }, body: blob });
    // Already there: it was stored, but the answer got lost.
    if (!res.ok && !/duplicate|already exists/i.test(await res.text().catch(() => ""))) throw new Error(String(res.status));
    return ask<Next>({ op: "part", id: this.id, session: this.session, stored: { part: this.part, bytes: blob.size, durationMs }, next: this.part + 1 });
  }

  /** Sends what waits, one part at a time and in order, then says it's done. */
  private async pump() {
    if (this.pumping || !this.id) return;
    this.pumping = true;
    let failingSince = 0;
    try {
      for (;;) {
        const next = this.queue[0];
        if (!next) {
          if (this.ended && (!this.media || this.flushed)) {
            await ask({ op: "finish", id: this.id, session: this.session, manual: this.manual });
            this.id = null;
            this.onOver();
          }
          return;
        }
        try {
          const r = await this.send(next.blob, next.durationMs);
          failingSince = 0;
          if (!r?.on) {
            // Over for the server (someone else took over): nothing more to send.
            this.queue = [];
            this.stop(false);
            this.id = null;
            this.onOver();
            return;
          }
          this.queue.shift();
          this.part++;
          this.url = r.url;
          if (r.stop) this.stop(true);
        } catch {
          failingSince ||= Date.now();
          if (Date.now() - failingSince > GIVE_UP_MS) {
            this.queue = [];
            this.stop(false);
            this.id = null;
            this.onOver();
            return;
          }
          await new Promise((done) => setTimeout(done, 2000));
        }
      }
    } catch {
      this.onOver(); // "done" didn't get through: the server closes it on its own
    } finally {
      this.pumping = false;
    }
  }
}

/** Records the call when it should be, and what the call screen shows about it (null: not a client call that's on). */
export function useCallRecorder({ callId, state, live, streams, onChange }: {
  callId: string | null;
  state: CallRecordingState | null;
  live: boolean;
  streams: (MediaStream | null)[];
  /** Something changed here: read the call again. */
  onChange: () => void;
}): ScreenRecording | null {
  const recorder = useRef<CallRecorder | null>(null);
  const [mine, setMine] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const starting = useRef(false);
  const waitUntil = useRef(0);
  const latest = useRef({ streams, onChange, callId, live });
  latest.current = { streams, onChange, callId, live };

  const drop = (manual: boolean) => {
    recorder.current?.stop(manual);
    recorder.current = null;
    setMine(false);
  };

  const begin = async (auto: boolean) => {
    if (!callId || starting.current || recorder.current) return;
    const problem = (message: string) => {
      waitUntil.current = Date.now() + 30_000;
      if (!auto) setError(message);
    };
    const type = recordingType();
    const ctx = sharedAudio();
    if (!type || !ctx) return problem("This browser can't record calls.");
    // The browser holds sound back until the page is touched once; it's asked again every few seconds.
    if (ctx.state !== "running") await ctx.resume().catch(() => undefined);
    if (sharedAudio()?.state !== "running") return void (auto ? undefined : setError("Tap the page once, then press Record again."));
    if (starting.current || recorder.current || latest.current.callId !== callId) return;
    starting.current = true;
    const r: CallRecorder = new CallRecorder(ctx, type, () => {
      if (recorder.current === r) drop(false);
      latest.current.onChange();
    });
    recorder.current = r;
    r.mix(latest.current.streams);
    try {
      const on = await r.start(callId, auto);
      if (recorder.current !== r) return;
      if (on) {
        setMine(true);
        setError(null);
      } else {
        recorder.current = null;
        r.stop(false);
        problem("Someone else is already recording this call.");
      }
    } catch {
      if (recorder.current === r) recorder.current = null;
      r.stop(false);
      problem("The recording couldn't start. Please try again.");
    } finally {
      starting.current = false;
    }
    latest.current.onChange();
  };

  // Everyone's sound, as they come and go.
  useEffect(() => {
    recorder.current?.mix(streams);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the streams themselves are what counts
  }, streams.concat(Array(Math.max(0, 8 - streams.length)).fill(null)).slice(0, 8));

  // On its own when it should be; off when the call is over, or another person pressed Stop. The state is read again
  // every few seconds, so a start that didn't work is tried again.
  useEffect(() => {
    if (!live || !callId) {
      if (recorder.current) drop(false);
      setError(null);
      waitUntil.current = 0;
      return;
    }
    const r = recorder.current;
    if (r) {
      if (state?.id && state.id === r.id) r.seen = true;
      else if (r.seen && state && !state.on && state.stopped) drop(true);
      return;
    }
    if (state?.can && state.auto && !state.on && Date.now() >= waitUntil.current) void begin(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- begin and drop only use refs
  }, [live, callId, state]);

  useEffect(() => {
    const leave = (e: PageTransitionEvent) => {
      if (!e.persisted) recorder.current?.abandon();
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      // Moving to the other layout ends the call; the recording still goes out.
      recorder.current?.stop(false);
      recorder.current = null;
    };
  }, []);

  if (!live || !callId || !state) return null;
  const on = mine || state.on;
  return {
    on,
    can: state.can,
    busy,
    error,
    onToggle: () => {
      setError(null);
      setBusy(true);
      const done = () => {
        setBusy(false);
        latest.current.onChange();
      };
      if (!on) return void begin(false).finally(done);
      // The server first, so it doesn't start again on its own on anyone's page.
      void ask({ op: "stop", callId })
        .then(() => drop(true))
        .catch(() => setError("The recording couldn't be stopped. Please try again."))
        .finally(done);
    },
  };
}
