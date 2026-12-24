"use client";

import { useEffect, useRef, useState } from "react";

/** The call dock's sounds (docs/COMM-HUB.md "Calls"): ringing, ringback, and who is speaking on a call with more people. */

// Browsers keep audio silent until the page was used once, so one shared AudioContext is woken by the first tap or
// key press anywhere; an incoming call then rings even when it arrives later.
let audio: AudioContext | null = null;
export function sharedAudio(): AudioContext | null {
  if (typeof window === "undefined" || typeof AudioContext === "undefined") return null;
  if (!audio || audio.state === "closed") {
    try {
      audio = new AudioContext();
    } catch {
      return null;
    }
  }
  if (audio.state === "suspended") void audio.resume().catch(() => undefined);
  return audio;
}
if (typeof window !== "undefined") {
  const wake = () => {
    if (sharedAudio()?.state === "running") {
      window.removeEventListener("pointerdown", wake, true);
      window.removeEventListener("keydown", wake, true);
    }
  };
  window.addEventListener("pointerdown", wake, true);
  window.addEventListener("keydown", wake, true);
}

/** Plays tones: [frequency(ies), start s, length s] at a volume, now. */
function tones(ctx: AudioContext, parts: [number[], number, number][], volume: number) {
  const now = ctx.currentTime;
  for (const [freqs, at, len] of parts) {
    for (const f of freqs) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0, now + at);
      g.gain.linearRampToValueAtTime(volume, now + at + 0.03);
      g.gain.setValueAtTime(volume, now + at + len - 0.05);
      g.gain.linearRampToValueAtTime(0, now + at + len);
      o.connect(g).connect(ctx.destination);
      o.start(now + at);
      o.stop(now + at + len + 0.02);
    }
  }
}

/**
 * The call's sounds: "ring" (incoming: a phone-style double ring every 3 s, with vibration where the device has it)
 * or "ringback" (outgoing: the quieter "ring-ring" a caller hears while it rings, India's 400 Hz cadence).
 */
export function useCallSound(kind: "ring" | "ringback" | null) {
  useEffect(() => {
    if (!kind) return;
    const play = () => {
      const ctx = sharedAudio();
      if (ctx && ctx.state === "running") {
        if (kind === "ring") tones(ctx, [[[880, 1180], 0, 0.4], [[880, 1180], 0.55, 0.4], [[880, 1180], 1.1, 0.4]], 0.12);
        else tones(ctx, [[[400, 450], 0, 0.4], [[400, 450], 0.6, 0.4]], 0.05);
      }
      if (kind === "ring") navigator.vibrate?.([600, 250, 600]);
    };
    play();
    const t = setInterval(play, 3000);
    return () => {
      clearInterval(t);
      if (kind === "ring") navigator.vibrate?.(0);
    };
  }, [kind]);
}

/** Louder than this (root mean square, 0 to 1) counts as speaking; quieter for this long as having stopped. */
const SPEAKING_LEVEL = 0.02;
const SPEAKING_HOLD_MS = 500;

/** Which of these people's sound is up right now, by listening to each stream (nothing is recorded or sent anywhere). */
export function useSpeaking(streams: Record<string, MediaStream | null>): ReadonlySet<string> {
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(new Set());
  const latest = useRef(streams);
  latest.current = streams;
  const on = Object.values(streams).some(Boolean);
  useEffect(() => {
    if (!on) return setSpeaking(new Set());
    const ctx = sharedAudio();
    if (!ctx) return;
    const taps = new Map<string, { stream: MediaStream; source: MediaStreamAudioSourceNode; analyser: AnalyserNode; at: number }>();
    const samples = new Float32Array(512);
    const look = () => {
      const now = Date.now();
      for (const [id, tap] of taps) {
        if (latest.current[id] === tap.stream) continue;
        tap.source.disconnect();
        taps.delete(id);
      }
      const loud = new Set<string>();
      for (const [id, stream] of Object.entries(latest.current)) {
        if (!stream?.getAudioTracks().length) continue;
        let tap = taps.get(id);
        if (!tap) {
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = samples.length;
          source.connect(analyser);
          tap = { stream, source, analyser, at: 0 };
          taps.set(id, tap);
        }
        tap.analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const v of samples) sum += v * v;
        if (Math.sqrt(sum / samples.length) > SPEAKING_LEVEL) tap.at = now;
        if (now - tap.at < SPEAKING_HOLD_MS) loud.add(id);
      }
      setSpeaking((cur) => (cur.size === loud.size && [...loud].every((id) => cur.has(id)) ? cur : loud));
    };
    const t = setInterval(look, 150);
    return () => {
      clearInterval(t);
      for (const tap of taps.values()) tap.source.disconnect();
    };
  }, [on]);
  return speaking;
}
