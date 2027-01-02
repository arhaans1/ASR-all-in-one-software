"use client";

import { formatCallDuration, microphoneProblem } from "@asr/core/comm-calls-client";
import { VOICE_BEAT_MS, type VoiceAgentCard, type VoiceCallStart, type VoiceConnect, type VoiceHandOff, type VoiceLine, type VoiceRing, type VoiceToolResult } from "@asr/core/voice-agent-client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { sharedAudio, useCallSound } from "@/components/comm-calls/call-audio";
import { fetchIncoming, useCalls, useRingTitle, VOICE_RING_EVENT } from "@/components/comm-calls/call-dock";
import { CallRecorder, recordingType } from "@/components/comm-calls/call-recorder";
import { CallScreen, type CallScreenPhase } from "@/components/comm-calls/call-screen";
import { callMicrophone, nativeCall, nativeCalls, onNativeCall } from "@/lib/native-calls";
import { SocketAgent, WebRtcAgent, type AgentClient, type AgentEvents } from "./clients";
import { TurnAgent } from "./turn-agent";

/** Calls with the voice Account Manager (docs/VOICE-AGENT.md), on the same call screen as calls with people. */

type Dock = {
  busy: boolean;
  /** Calls a client account's Account Manager. */
  call: (subAccountId: string, card: VoiceAgentCard) => void;
  /** The agency's own practice call. */
  test: (agencyId: string, name: string) => void;
};
const Context = createContext<Dock | null>(null);
export const useVoiceAgent = () => useContext(Context);

class Refused extends Error {}
async function ask<T>(body: unknown, keepalive = false): Promise<T> {
  const res = await fetch("/api/voice-agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive });
  if (res.ok) return (await res.json()) as T;
  const said = res.status === 403 ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
  throw new Refused(said || "The call didn't connect. Please try again.");
}

type Live = { client: AgentClient | null; mic: MediaStream | null; recorder: CallRecorder | null; callId: string | null; lines: Map<string, VoiceLine>; unsent: Set<string>; since: number; timers: ReturnType<typeof setInterval>[]; over: boolean; /** The phone app shows this call on its own call screen. */ ring: string | null };
type Screen = { phase: CallScreenPhase; name: string; avatar: string; notice: string; recording: boolean };

export function VoiceAgentDock({ children }: { children: ReactNode }) {
  const calls = useCalls();
  const live = useRef<Live | null>(null);
  const sound = useRef<HTMLAudioElement | null>(null);
  const [screen, setScreen] = useState<Screen | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [minimised, setMinimised] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [ring, setRing] = useState<VoiceRing | null>(null);
  const ringing = useRef<VoiceRing | null>(null);
  const quiet = useRef(new Set<string>());
  const phoneRings = !!ring && !!nativeCalls() && document.visibilityState === "hidden";
  useCallSound(ring && !phoneRings ? "ring" : screen?.phase === "preparing" ? "ringback" : null);
  useRingTitle(ring ? `📞 ${ring.name} is calling` : null);

  const pending = (l: Live) => {
    const out = [...l.unsent].map((k) => l.lines.get(k)!).filter((x) => x.text);
    l.unsent.clear();
    return out;
  };
  const finish = useCallback((l: Live, reason: "hung_up" | "agent" | "time_limit" | "failed" | "left", message: string | null = null): Promise<unknown> => {
    if (l.over) return Promise.resolve();
    l.over = true;
    for (const t of l.timers) clearInterval(t);
    l.recorder?.stop(false);
    l.client?.close();
    l.mic?.getTracks().forEach((t) => t.stop());
    if (sound.current) sound.current.srcObject = null;
    if (l.ring) nativeCall.update(l.ring, "ended");
    const ended = l.callId ? ask({ op: "end", callId: l.callId, reason, lines: pending(l).slice(-200) }, reason === "left").catch(() => undefined) : Promise.resolve();
    if (live.current === l) live.current = null;
    setScreen(null);
    setMuted(false);
    setMinimised(false);
    setElapsed(0);
    setError(message);
    return ended;
  }, []);

  const begin = useCallback(
    async (where: { subAccountId: string | null; agencyId: string | null; answer?: string }, card: { name: string; avatar: string; notice: string }) => {
      if (live.current || calls?.busy) return;
      const l: Live = { client: null, mic: null, recorder: null, callId: null, lines: new Map(), unsent: new Set(), since: 0, timers: [], over: false, ring: where.answer ?? null };
      live.current = l;
      setError(null);
      setScreen({ phase: where.answer ? "connecting" : "preparing", ...card, recording: false });
      if (where.answer) nativeCall.update(where.answer, "active");
      // Within the tap: the browser lets sound play from here on.
      const ctx = sharedAudio();
      try {
        if (!navigator.mediaDevices?.getUserMedia || !ctx) throw new DOMException("", "unsupported");
        l.mic = await callMicrophone({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (e) {
        if (where.answer) l.callId = where.answer; // the ring is over for everyone
        return void finish(l, "failed", microphoneProblem(e instanceof DOMException ? e.name : null));
      }
      // They hung up while the browser was asking.
      if (l.over) return l.mic.getTracks().forEach((t) => t.stop());
      try {
        if (ctx!.state !== "running") await Promise.race([ctx!.resume(), new Promise((ok) => setTimeout(ok, 3000))]);
        const s = await ask<VoiceCallStart>(where.answer ? { op: "accept", callId: where.answer } : { op: "start", subAccountId: where.subAccountId, agencyId: where.agencyId });
        l.callId = s.callId;
        if (l.over) return void ask({ op: "end", callId: s.callId, reason: "hung_up", lines: [] }).catch(() => undefined);
        const end = (why: "closed" | "failed", message?: string) => void finish(l, why === "failed" || !l.since ? "failed" : "agent", why === "failed" || !l.since ? message || "The call was cut off. Please try again." : null);
        /** It finishes what it's saying first; then the person it hands the call to is rung. */
        const done = async (to?: VoiceHandOff) => {
          await finish(l, "agent");
          if (to && where.subAccountId) await handOver.current?.(where.subAccountId, to);
        };
        const bye = (to?: VoiceHandOff) => {
          const asked = Date.now();
          l.timers.push(setInterval(() => (Date.now() - asked > 1200 && !l.client?.speaking) || Date.now() - asked > 15_000 ? void (l.over || done(to)) : undefined, 250));
        };
        const on: AgentEvents = {
          ready: () => {
            if (l.over || l.since) return;
            l.since = Date.now();
            if (l.ring) nativeCall.update(l.ring, "connected");
            setScreen((v) => v && { ...v, phase: "connected" });
            // Left open for its whole length: how far along, and that it's still on.
            l.timers.push(
              setInterval(() => {
                const secs = Math.floor((Date.now() - l.since) / 1000);
                setElapsed(secs);
                if (secs === s.maxSeconds - 60) l.client?.hint("One minute is left on this call. Wrap up: say what happens next, and say goodbye.");
                if (secs >= s.maxSeconds) finish(l, "time_limit", "The call reached its time limit. Call again any time.");
              }, 1000),
              setInterval(() => {
                const lines = pending(l).slice(0, 200);
                void ask<{ on: boolean }>({ op: "beat", callId: s.callId, lines })
                  .then((r) => !r.on && finish(l, "hung_up"))
                  .catch(() => lines.forEach((x) => l.unsent.add([...l.lines].find(([, v]) => v.seq === x.seq)![0])));
              }, VOICE_BEAT_MS),
            );
            const type = s.record ? recordingType() : null;
            if (type) {
              const r: CallRecorder = new CallRecorder(ctx!, type, () => setScreen((v) => v && { ...v, recording: false }));
              l.recorder = r;
              r.mix([l.mic, l.client!.voice]);
              void r.start(s.callId, true, true).then((ok) => ok && !l.over && setScreen((v) => v && { ...v, recording: true })).catch(() => undefined);
            }
          },
          line: (key: string, who: "agent" | "person", text: string) => {
            const old = l.lines.get(key);
            l.lines.set(key, { seq: old?.seq ?? l.lines.size + 1, who, text: text.slice(0, 4000), at: old?.at ?? Math.max(0, Math.round((Date.now() - (l.since || Date.now())) / 1000)) });
            l.unsent.add(key);
          },
          tool: (id: string, name: string, args: Record<string, unknown>) => {
            void ask<VoiceToolResult>({ op: "tool", callId: s.callId, name, args })
              .catch((): VoiceToolResult => ({ ok: false, text: "That didn't work. Say you'll pass it on to the team." }))
              .then((r) => {
                if (l.over) return;
                l.client?.answer(id, r.text, r.ok, !!r.end);
                if (r.end) bye(r.handOff);
              });
          },
          bye,
          ended: end,
        };
        const client: AgentClient = s.transport === "webrtc" ? new WebRtcAgent(l.mic, on) : s.transport === "turns" ? new TurnAgent(ctx!, l.mic, on, s.callId) : new SocketAgent(ctx!, l.mic, on);
        l.client = client;
        if (sound.current) {
          sound.current.srcObject = client.voice;
          void sound.current.play().catch(() => undefined);
        }
        const sdp = await client.offer();
        const { connect } = await ask<{ connect: VoiceConnect }>({ op: "connect", callId: s.callId, sdp });
        if (l.over) return;
        setScreen((v) => v && { ...v, phase: "connecting" });
        await client.open(connect);
        l.timers.push(setInterval(() => !l.since && finish(l, "failed", "The call didn't connect. Please try again."), 20_000));
      } catch (e) {
        finish(l, "failed", e instanceof Refused ? e.message : "The call didn't connect. Please try again.");
      }
    },
    [calls?.busy, finish],
  );

  useEffect(() => {
    const leave = (e: PageTransitionEvent) => {
      const l = live.current;
      if (e.persisted || !l) return;
      l.recorder?.abandon();
      finish(l, "left");
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      if (live.current) finish(live.current, "left");
    };
  }, [finish]);

  // Handing over to a person: the ordinary client call, once this one is off the line.
  const handOver = useRef<((sub: string, to: VoiceHandOff) => Promise<void>) | null>(null);
  handOver.current = async (sub, to) =>
    calls?.placeCall(sub, { name: to.name, calleeId: to.id, manager: to.manager, onFallback: () => setError(`${to.name} couldn't pick up. Call your Account Manager again, or ask for a callback in the chat.`) });

  // A call it makes (docs/VOICE-AGENT.md "Outgoing calls"): the call dock hears the ring and passes it on.
  const stopRing = useCallback((note: string | null = null) => {
    if (ringing.current) quiet.current.add(ringing.current.id);
    ringing.current = null;
    setRing(null);
    if (note) setError(note);
  }, []);
  const answer = useCallback(
    (r: VoiceRing) => {
      stopRing();
      void begin({ subAccountId: r.subAccountId, agencyId: null, answer: r.id }, r);
    },
    [begin, stopRing],
  );
  const decline = useCallback(() => {
    const id = ringing.current?.id;
    if (!id) return;
    stopRing();
    nativeCall.update(id, "ended");
    void fetch(`/api/comm-calls/${id}/decline`, { method: "POST" }).catch(() => undefined);
  }, [stopRing]);
  useEffect(() => {
    const onRing = (e: Event) => {
      const { ring: r, accept } = (e as CustomEvent<{ ring: VoiceRing; accept: boolean }>).detail;
      if (live.current || (quiet.current.has(r.id) && !accept)) return;
      // Opened from a notification, a browser plays no sound before a tap: then it rings here, and one tap answers.
      if (accept && (nativeCalls() || sharedAudio()?.state === "running")) return answer(r);
      if (ringing.current?.id === r.id) return;
      ringing.current = r;
      setError(null);
      setMinimised(false);
      setRing(r);
    };
    window.addEventListener(VOICE_RING_EVENT, onRing);
    return () => window.removeEventListener(VOICE_RING_EVENT, onRing);
  }, [answer]);
  // Still ringing? They may have answered on another device, or nobody did.
  useEffect(() => {
    if (!ring) return;
    const t = setInterval(() => void fetchIncoming().then((now) => now && ringing.current?.id === ring.id && now.voice?.id !== ring.id && stopRing()), 3000);
    return () => clearInterval(t);
  }, [ring, stopRing]);
  // The phone app's own call screen: hanging up, declining and muting there.
  useEffect(() => {
    if (!nativeCalls()) return;
    const stops = [
      onNativeCall<{ callId: string }>("ended", (e) => {
        if (ringing.current?.id === e.callId) decline();
        else if (live.current?.ring === e.callId) void finish(live.current, "hung_up");
      }),
      onNativeCall<{ callId: string; muted: boolean }>("muted", (e) => {
        if (live.current?.ring !== e.callId) return;
        live.current.mic?.getAudioTracks().forEach((t) => (t.enabled = !e.muted));
        setMuted(e.muted);
      }),
    ];
    return () => stops.forEach((stop) => stop());
  }, [decline, finish]);

  const shown: Screen | null = screen ?? (ring && { phase: "incoming", name: ring.name, avatar: ring.avatar, notice: ring.notice, recording: false });
  const busy = !!shown;
  const value = useMemo<Dock>(
    () => ({
      busy,
      call: (subAccountId, card) => void begin({ subAccountId, agencyId: null }, card),
      test: (agencyId, name) => void begin({ subAccountId: null, agencyId }, { name, avatar: "", notice: "" }),
    }),
    [busy, begin],
  );
  return (
    <Context.Provider value={value}>
      {children}
      <audio ref={sound} autoPlay className="hidden" />
      {shown ? (
        <CallScreen
          phase={shown.phase}
          name={shown.name}
          photo={shown.avatar || null}
          note={shown.notice || null}
          subtitle={shown.phase === "incoming" && !/account manager/i.test(shown.name) ? "Account Manager" : ""}
          incomingLabel="is calling"
          elapsed={shown.phase === "connected" ? formatCallDuration(elapsed * 1000) : null}
          ringingFor=""
          muted={muted}
          minimised={minimised}
          onMinimise={() => setMinimised(true)}
          onRestore={() => setMinimised(false)}
          onAccept={() => ringing.current && answer(ringing.current)}
          onDecline={decline}
          onDeclineWithMessage={null}
          onHangUp={() => live.current && void finish(live.current, "hung_up")}
          onToggleMute={() => {
            const next = !muted;
            live.current?.mic?.getAudioTracks().forEach((t) => (t.enabled = !next));
            setMuted(next);
            if (live.current?.ring) nativeCall.setMuted(live.current.ring, next);
          }}
          kind={null}
          people={null}
          add={null}
          speaker={null}
          onToggleSpeaker={() => undefined}
          recording={shown.recording ? { on: true, can: false, busy: false, error: null, onToggle: () => undefined } : null}
          camera={null}
          faces={null}
        />
      ) : null}
      {error ? (
        <div role="alert" className="fixed inset-x-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-[70] mx-auto flex max-w-md items-start gap-3 rounded-xl border border-line bg-surface p-4 text-sm text-ink shadow-lg sm:bottom-6" data-voice-error>
          <p className="min-w-0 flex-1">{error}</p>
          <button type="button" onClick={() => setError(null)} className="shrink-0 font-medium text-brand hover:underline">Close</button>
        </div>
      ) : null}
    </Context.Provider>
  );
}
