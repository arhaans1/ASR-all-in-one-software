"use client";

import { CALL_RING_TIMEOUT_MS, formatCallDuration, type CallView, type IceServer } from "@asr/core/comm-calls-client";
import { Mic, MicOff, Phone, PhoneIncoming, PhoneOff } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "@/components/ui";
import { answerCallAction, callBackAction, callIceAction, endCallAction, getCallAction, incomingCallsAction, startCallAction } from "./actions";

/**
 * In-app voice calls (docs/COMM-HUB.md "Calls"): browser to browser audio (WebRTC). The two session descriptions travel
 * through the database (app.comm_call_*), read as the person; a Realtime ping on `comm-call-<me>` (ids only) says when
 * to read again, with a poll as the fallback. Mounted once in the agency and client-account layouts, so an incoming call
 * rings on any page; a push's "?call=<id>" link answers it. No phone numbers: nothing here dials one.
 */

type Phase = "idle" | "preparing" | "outgoing" | "incoming" | "connecting" | "connected";
type Fallback = (reason: "unavailable" | "no_answer", message: string) => void;
type CallsApi = {
  /** A client calls their Account Manager. `onFallback` offers a callback or voice note when they can't answer. */
  placeCall: (subAccountId: string, opts: { name: string; onFallback?: Fallback }) => Promise<void>;
  /** The team calls back the person who asked (a callback card's "Call back now"). */
  callBack: (callbackId: string, opts: { name: string; onError?: (message: string) => void }) => Promise<void>;
  busy: boolean;
};
const CallsContext = createContext<CallsApi | null>(null);
/** The call engine (null outside the agency and client-account pages). */
export const useCalls = () => useContext(CallsContext);

const ENDED = new Set(["declined", "missed", "cancelled", "ended", "failed"]);

/** Waits until the browser has found its network routes (or a short time), so one description carries them all. */
function gathered(pc: RTCPeerConnection, ms = 2500): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => pc.iceGatheringState === "complete" && done();
    const timer = setTimeout(done, ms);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

/** A soft two-tone ring (Web Audio), while a call rings. Browsers may keep it silent until the page was used once. */
function useRingtone(on: boolean) {
  useEffect(() => {
    if (!on) return;
    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioContext();
    } catch {
      return;
    }
    const ring = () => {
      if (!ctx || ctx.state === "closed") return;
      const now = ctx.currentTime;
      for (const [i, f] of [440, 480].entries()) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0, now + i * 0.4);
        g.gain.linearRampToValueAtTime(0.08, now + i * 0.4 + 0.05);
        g.gain.linearRampToValueAtTime(0, now + i * 0.4 + 0.35);
        o.connect(g).connect(ctx.destination);
        o.start(now + i * 0.4);
        o.stop(now + i * 0.4 + 0.4);
      }
    };
    ring();
    const t = setInterval(ring, 2500);
    return () => {
      clearInterval(t);
      void ctx?.close().catch(() => undefined);
    };
  }, [on]);
}

/** Pings on this person's call channel (ids only). Returns whether Realtime is connected. */
function useCallChannel(me: string, onPing: (callId: string) => void) {
  const latest = useRef(onPing);
  latest.current = onPing;
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key || !me) return;
    let cancelled = false;
    let stop: (() => void) | null = null;
    void import("@supabase/supabase-js")
      .then(({ createClient }) => {
        if (cancelled) return;
        const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
        const channel = client
          .channel(`comm-call-${me}`)
          .on("broadcast", { event: "call" }, ({ payload }) => latest.current(String((payload as { call_id?: string })?.call_id ?? "")))
          .subscribe((status) => setConnected(status === "SUBSCRIBED"));
        stop = () => void client.removeChannel(channel);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
      setConnected(false);
    };
  }, [me]);
  return connected;
}

export function CallDock({ me, children }: { me: string; children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [call, setCall] = useState<CallView | null>(null);
  const [peer, setPeer] = useState("");
  const [muted, setMuted] = useState(false);
  const [since, setSince] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [, tick] = useState(0);
  const pc = useRef<RTCPeerConnection | null>(null);
  const local = useRef<MediaStream | null>(null);
  const remote = useRef<HTMLAudioElement | null>(null);
  const callId = useRef<string | null>(null);
  const phaseRef = useRef<Phase>("idle");
  const ringTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallback = useRef<Fallback | null>(null);
  const ignored = useRef(new Set<string>());
  phaseRef.current = phase;

  const go = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  /** Closes the connection and microphone; `message` stays on screen for a moment. */
  const cleanup = useCallback((message: string | null = null) => {
    if (ringTimer.current) clearTimeout(ringTimer.current);
    ringTimer.current = null;
    pc.current?.close();
    pc.current = null;
    local.current?.getTracks().forEach((t) => t.stop());
    local.current = null;
    if (remote.current) remote.current.srcObject = null;
    if (callId.current) ignored.current.add(callId.current);
    callId.current = null;
    fallback.current = null;
    setCall(null);
    setMuted(false);
    setSince(null);
    go("idle");
    setNotice(message);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  /** A connection with the microphone on, for either side. */
  const connect = async (): Promise<RTCPeerConnection> => {
    const ice = await callIceAction();
    const servers: IceServer[] = ice.ok ? ice.data : [{ urls: "stun:stun.l.google.com:19302" }];
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      throw new Error("Allow the microphone to make or take calls.");
    }
    local.current = stream;
    const conn = new RTCPeerConnection({ iceServers: servers });
    pc.current = conn;
    stream.getTracks().forEach((t) => conn.addTrack(t, stream));
    conn.ontrack = (e) => {
      if (remote.current) {
        remote.current.srcObject = e.streams[0] ?? new MediaStream([e.track]);
        void remote.current.play().catch(() => undefined);
      }
    };
    conn.onconnectionstatechange = () => {
      if (conn !== pc.current) return;
      if (conn.connectionState === "connected") {
        go("connected");
        setSince((s) => s ?? Date.now());
      } else if (conn.connectionState === "failed") {
        const id = callId.current;
        if (id) void endCallAction(id, "failed");
        cleanup("The call dropped. Please try again.");
      }
    };
    return conn;
  };

  /** Reads the call again (as the person) and acts on what changed. */
  const refresh = useCallback(async () => {
    const id = callId.current;
    if (!id) return;
    const r = await getCallAction(id);
    if (!r.ok || id !== callId.current) return;
    const c = r.data;
    if (!c) return cleanup("The call ended.");
    setCall(c);
    if (ENDED.has(c.status)) {
      const fb = fallback.current;
      const p = phaseRef.current;
      if (c.role === "caller" && p === "outgoing" && fb && (c.status === "declined" || c.status === "missed")) {
        cleanup(null);
        fb("no_answer", `${c.callee.name.split(" ")[0]} can't take the call right now.`);
      } else {
        cleanup(p === "incoming" ? "Missed call." : c.status === "declined" ? "They can't take the call right now." : "Call ended.");
      }
      return;
    }
    if (c.status === "accepted" && c.role === "caller" && c.answer && pc.current && !pc.current.remoteDescription) {
      if (ringTimer.current) clearTimeout(ringTimer.current);
      go("connecting");
      try {
        await pc.current.setRemoteDescription({ type: "answer", sdp: c.answer });
      } catch {
        void endCallAction(id, "failed");
        cleanup("The call couldn't connect.");
      }
    }
  }, [cleanup]);

  // Ringing for me: the Realtime ping, a poll, and the push's ?call= link.
  const checkIncoming = useCallback(async () => {
    if (phaseRef.current !== "idle") return;
    const r = await incomingCallsAction();
    if (!r.ok || phaseRef.current !== "idle") return;
    const c = r.data.find((x) => !ignored.current.has(x.id) && x.status === "ringing" && x.offer);
    if (!c) return;
    callId.current = c.id;
    setCall(c);
    setPeer(c.direction === "to_agency" ? `${c.caller.name} · ${c.clientName}` : c.caller.name);
    go("incoming");
  }, []);

  const connected = useCallChannel(me, (id) => {
    if (id && id === callId.current) void refresh();
    else if (phaseRef.current === "idle") void checkIncoming();
  });

  useEffect(() => {
    void checkIncoming();
    const t = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (phaseRef.current === "idle") void checkIncoming();
    }, connected ? 20_000 : 8_000);
    return () => clearInterval(t);
  }, [checkIncoming, connected]);

  // While a call is on: read it often (the ping usually arrives first).
  useEffect(() => {
    if (phase === "idle" || phase === "preparing") return;
    const t = setInterval(() => void refresh(), phase === "connected" ? 5000 : 1500);
    return () => clearInterval(t);
  }, [phase, refresh]);

  // The timer on screen.
  useEffect(() => {
    if (phase === "idle") return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  // Leaving the page hangs up (best effort; the database ends forgotten calls on its own).
  useEffect(() => {
    const leave = () => {
      const id = callId.current;
      if (id && phaseRef.current !== "idle") void endCallAction(id);
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);

  const startOutgoing = async (name: string, start: (offer: string) => ReturnType<typeof startCallAction>, onFallback: Fallback | null, onError: (m: string) => void) => {
    if (phaseRef.current !== "idle") return onError("You're already on a call.");
    setPeer(name);
    setNotice(null);
    go("preparing");
    try {
      const conn = await connect();
      await conn.setLocalDescription(await conn.createOffer());
      await gathered(conn);
      const sdp = conn.localDescription?.sdp ?? "";
      const r = await start(sdp);
      if (!r.ok) throw new Error(r.error);
      if (!r.data.ok) {
        cleanup(null);
        if (onFallback) onFallback("unavailable", r.data.message);
        else onError(r.data.message);
        return;
      }
      const id = r.data.id;
      callId.current = id;
      fallback.current = onFallback;
      go("outgoing");
      ringTimer.current = setTimeout(() => {
        if (callId.current !== id || phaseRef.current !== "outgoing") return;
        void endCallAction(id, "missed");
        const fb = fallback.current;
        cleanup(fb ? null : "No answer.");
        fb?.("no_answer", `${name.split(" ")[0]} didn't pick up.`);
      }, CALL_RING_TIMEOUT_MS);
    } catch (error) {
      cleanup(null);
      onError(error instanceof Error ? error.message : "The call couldn't start.");
    }
  };

  const api = useMemo<CallsApi>(
    () => ({
      busy: phase !== "idle",
      placeCall: (subAccountId, opts) =>
        startOutgoing(opts.name, (offer) => startCallAction(subAccountId, offer), opts.onFallback ?? null, (m) => setNotice(m)),
      callBack: (callbackId, opts) =>
        startOutgoing(opts.name, (offer) => callBackAction(callbackId, offer), null, (m) => (opts.onError ? opts.onError(m) : setNotice(m))),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the engine's refs are stable
    [phase],
  );

  const accept = async () => {
    const c = call;
    if (!c?.offer || phaseRef.current !== "incoming") return;
    go("connecting");
    try {
      const conn = await connect();
      await conn.setRemoteDescription({ type: "offer", sdp: c.offer });
      await conn.setLocalDescription(await conn.createAnswer());
      await gathered(conn);
      const r = await answerCallAction(c.id, conn.localDescription?.sdp ?? "");
      if (!r.ok) throw new Error(r.error);
    } catch (error) {
      cleanup(error instanceof Error ? error.message : "The call couldn't connect.");
    }
  };
  const acceptRef = useRef(accept);
  acceptRef.current = accept;

  // A tapped push opens "...?call=<id>": answer that call (once).
  useEffect(() => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("call");
    if (!id) return;
    url.searchParams.delete("call");
    window.history.replaceState(window.history.state, "", url);
    void (async () => {
      const r = await getCallAction(id);
      if (!r.ok || !r.data) return;
      const c = r.data;
      if (c.role !== "callee" || c.status !== "ringing" || !c.offer) return setNotice(c.status === "ringing" ? null : "That call has ended.");
      if (phaseRef.current !== "idle") return;
      callId.current = c.id;
      setCall(c);
      setPeer(c.direction === "to_agency" ? `${c.caller.name} · ${c.clientName}` : c.caller.name);
      go("incoming");
      await acceptRef.current();
    })();
  }, []);

  const hangUp = () => {
    const id = callId.current;
    if (id) void endCallAction(id);
    cleanup(phaseRef.current === "incoming" ? null : "Call ended.");
  };
  const toggleMute = () => {
    const next = !muted;
    local.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
    setMuted(next);
  };

  useRingtone(phase === "incoming");
  const elapsed = since ? formatCallDuration(Date.now() - since) : null;
  const ringing = call ? formatCallDuration(Date.now() - new Date(call.createdAt).getTime()) : "";

  return (
    <CallsContext.Provider value={api}>
      {children}
      {/* The other side's voice. */}
      <audio ref={remote} autoPlay className="hidden" />
      {phase !== "idle" ? (
        <div role="dialog" aria-modal="false" aria-label="Call" data-call-dock={phase} className="fixed right-4 bottom-4 z-50 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-4 shadow-xl">
          <div className="flex items-center gap-3">
            <span className={cn("grid size-11 shrink-0 place-items-center rounded-full", phase === "incoming" ? "animate-pulse bg-success/15 text-success" : "bg-brand/10 text-brand")}>
              {phase === "incoming" ? <PhoneIncoming className="size-5" /> : <Phone className="size-5" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold text-ink">{peer}</p>
              <p className="text-sm text-muted" aria-live="polite">
                {phase === "preparing" ? "Starting the call…" :
                  phase === "outgoing" ? `Ringing… ${ringing}` :
                  phase === "incoming" ? (call?.direction === "to_client" ? "is calling you back" : "is calling") :
                  phase === "connecting" ? "Connecting…" :
                  elapsed ? <span data-call-timer>{elapsed}</span> : "Connected"}
              </p>
            </div>
          </div>
          <div className="mt-4 flex items-center justify-end gap-2">
            {phase === "incoming" ? (
              <>
                <button type="button" onClick={hangUp} className="inline-flex h-10 items-center gap-1.5 rounded-full bg-danger px-4 text-sm font-medium text-white hover:opacity-90">
                  <PhoneOff className="size-4" /> Decline
                </button>
                <button type="button" onClick={() => void accept()} className="inline-flex h-10 items-center gap-1.5 rounded-full bg-success px-4 text-sm font-medium text-white hover:opacity-90">
                  <Phone className="size-4" /> Accept
                </button>
              </>
            ) : (
              <>
                {phase === "connecting" || phase === "connected" ? (
                  <button type="button" onClick={toggleMute} aria-pressed={muted} className={cn("inline-flex h-10 items-center gap-1.5 rounded-full border border-line px-4 text-sm font-medium", muted ? "bg-surface-muted text-ink" : "text-ink hover:bg-surface-muted")}>
                    {muted ? <MicOff className="size-4" /> : <Mic className="size-4" />} {muted ? "Unmute" : "Mute"}
                  </button>
                ) : null}
                <button type="button" onClick={hangUp} disabled={phase === "preparing"} className="inline-flex h-10 items-center gap-1.5 rounded-full bg-danger px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
                  <PhoneOff className="size-4" /> {phase === "outgoing" ? "Cancel" : "Hang up"}
                </button>
              </>
            )}
          </div>
        </div>
      ) : notice ? (
        <div role="status" className="fixed right-4 bottom-4 z-50 max-w-sm rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink shadow-lg">
          {notice}
        </div>
      ) : null}
    </CallsContext.Provider>
  );
}
