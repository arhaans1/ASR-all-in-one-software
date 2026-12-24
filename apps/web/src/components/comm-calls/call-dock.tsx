"use client";

import {
  CALL_CANDIDATES_BATCH,
  CALL_RECONNECT_MS,
  CALL_RING_TIMEOUT_MS,
  formatCallDuration,
  type CallCandidate,
  type CallEndDetail,
  type CallView,
  type IceServer,
} from "@asr/core/comm-calls-client";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  answerCallAction,
  callBackAction,
  callClientAction,
  callCandidatesAction,
  callConnectedAction,
  callIceAction,
  endCallAction,
  getCallAction,
  restartCallAction,
  declineWithMessageAction,
  startCallAction,
} from "./actions";
import { OPEN_EVENT } from "@/lib/native-bridge";
import { callMicrophone, nativeCall, nativeCallInfo, nativeCalls, onNativeCall } from "@/lib/native-calls";
import { CallScreen } from "./call-screen";

/**
 * In-app voice calls (docs/COMM-HUB.md "Calls"): browser to browser audio (WebRTC). The two session descriptions travel
 * through the database (app.comm_call_*), read as the person; a Realtime ping on `comm-call-<me>` (ids only) says when
 * to read again, with a poll as the fallback. Mounted once in the agency and client-account layouts, so an incoming call
 * rings on any page; a push's "?call=<id>" link answers it. No phone numbers: nothing here dials one.
 *
 * Connecting reliably: each side's description carries the routes found in its first 2.5 s; routes found later
 * (TURN relays often are) follow as ICE candidates (trickle ICE). A connection that drops (Wi-Fi to mobile data, a
 * tunnel) shows "Reconnecting…" while the caller restarts ICE, for up to 10 s. A tapped notification is handed to this
 * page by the service worker instead of reloading it, so a call that's on stays on.
 *
 * In the phone app the phone itself rings (CallKit, ConnectionService; native-calls.ts): this page then stays quiet,
 * takes the call answered there, and tells the phone's call screen how the call is going.
 */

type Phase = "idle" | "preparing" | "outgoing" | "incoming" | "connecting" | "connected" | "reconnecting";
type Fallback = (reason: "unavailable" | "no_answer", message: string) => void;
type CallsApi = {
  /** A client calls their Account Manager. `onFallback` offers a callback or voice note when they can't answer. */
  placeCall: (subAccountId: string, opts: { name: string; onFallback?: Fallback }) => Promise<void>;
  /** The team calls back the person who asked (a callback card's "Call back now"). */
  callBack: (callbackId: string, opts: { name: string; onError?: (message: string) => void }) => Promise<void>;
  /** The team calls one of the client's people (the chat's Call button, a call line's or the Calls tab's Call back). */
  callClient: (subAccountId: string, calleeId: string, opts: { name: string; onError?: (message: string) => void }) => Promise<void>;
  busy: boolean;
};
const CallsContext = createContext<CallsApi | null>(null);
/** The call engine (null outside the agency and client-account pages). */
export const useCalls = () => useContext(CallsContext);

const ENDED = new Set(["declined", "missed", "cancelled", "ended", "failed"]);

/** Waits until the browser has found its network routes (or a short time); routes found later are trickled. */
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

/** Whether the call's selected route goes through a TURN relay (for the call record; false when unknown). */
async function relayedNow(conn: RTCPeerConnection): Promise<boolean> {
  try {
    const stats = await conn.getStats();
    let pairId: string | undefined;
    stats.forEach((r: { type: string; selectedCandidatePairId?: string }) => {
      if (r.type === "transport" && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId;
    });
    let pair: { localCandidateId?: string; remoteCandidateId?: string } | undefined;
    stats.forEach((r: { type: string; id: string; selected?: boolean; nominated?: boolean; state?: string; localCandidateId?: string; remoteCandidateId?: string }) => {
      if (pair || r.type !== "candidate-pair") return;
      if (pairId ? r.id === pairId : r.selected || (r.nominated && r.state === "succeeded")) pair = r;
    });
    if (!pair) return false;
    const type = (id?: string) => (id ? (stats.get(id) as { candidateType?: string } | undefined)?.candidateType : undefined);
    return type(pair.localCandidateId) === "relay" || type(pair.remoteCandidateId) === "relay";
  } catch {
    return false;
  }
}

/** The part of a path that decides which layout (and call dock) a page is in: /agency/<id> or /s/<id>. */
const layoutRoot = (path: string) => path.split("/").slice(0, 3).join("/");

// ── Sounds, vibration and the screen ─────────────────────────────────────────────────────────────────────────────
// Browsers keep audio silent until the page was used once, so one shared AudioContext is woken by the first tap or
// key press anywhere; an incoming call then rings even when it arrives later.
let audio: AudioContext | null = null;
function sharedAudio(): AudioContext | null {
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
function useCallSound(kind: "ring" | "ringback" | null) {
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

/** Keeps the screen on during a call (where the browser allows it), again after the page comes back into view. */
function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on || typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    let lock: { release: () => Promise<void> } | null = null;
    let stopped = false;
    const take = () => {
      if (stopped || document.visibilityState !== "visible") return;
      void (navigator as Navigator & { wakeLock: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock
        .request("screen")
        .then((l) => (stopped ? void l.release().catch(() => undefined) : (lock = l)))
        .catch(() => undefined);
    };
    take();
    document.addEventListener("visibilitychange", take);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", take);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

/** "📞 <name> is calling" in the tab's title while a call rings (alternating with the page's own title). */
function useRingTitle(text: string | null) {
  useEffect(() => {
    if (!text) return;
    const original = document.title;
    let flip = false;
    const t = setInterval(() => {
      flip = !flip;
      document.title = flip ? text : original;
    }, 1000);
    return () => {
      clearInterval(t);
      document.title = original;
    };
  }, [text]);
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

/** Calls ringing for me, by GET (not a server action, which would queue the page's own saves behind each poll). */
async function fetchIncoming(): Promise<CallView[] | null> {
  try {
    const res = await fetch("/api/comm-calls/incoming", { cache: "no-store", headers: { accept: "application/json" } });
    if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return null;
    const calls: unknown = await res.json();
    return Array.isArray(calls) ? (calls as CallView[]) : null;
  } catch {
    return null;
  }
}

export function CallDock({ me, children }: { me: string; children: ReactNode }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("idle");
  const [call, setCall] = useState<CallView | null>(null);
  const [peer, setPeer] = useState("");
  const [muted, setMuted] = useState(false);
  const [since, setSince] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [minimised, setMinimised] = useState(false);
  const [speaker, setSpeaker] = useState(false);
  /** The call the phone's own call screen has (the phone app only). */
  const [onPhone, setOnPhone] = useState<string | null>(null);
  const [, tick] = useState(0);
  const pc = useRef<RTCPeerConnection | null>(null);
  const local = useRef<MediaStream | null>(null);
  const remote = useRef<HTMLAudioElement | null>(null);
  const callId = useRef<string | null>(null);
  const role = useRef<"caller" | "callee" | null>(null);
  const phaseRef = useRef<Phase>("idle");
  const ringTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallback = useRef<Fallback | null>(null);
  const ignored = useRef(new Set<string>());
  // Trickle ICE: whether this side's description went out (later candidates are sent on their own), the ones waiting
  // to go, how many of the other side's were added, and the ones that came before the description they belong to.
  const described = useRef(false);
  const outbox = useRef<CallCandidate[]>([]);
  const flushing = useRef(false);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const appliedRemote = useRef(0);
  const laterRemote = useRef<CallCandidate[]>([]);
  // Reconnecting: whether the call ever connected, the latest restart offer sent (caller) or answered (callee), the
  // restart answer applied (caller), and the give-up and retry timers.
  const wasConnected = useRef(false);
  const settingAnswer = useRef(false);
  const restartSeq = useRef(0);
  const restartApplied = useRef(0);
  const restarting = useRef(false);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  // Bumped whenever a call is closed here: a call still being set up (microphone, routes, the start request) sees it
  // changed and stops, so Cancel works from the first moment.
  const attempt = useRef(0);
  phaseRef.current = phase;

  const go = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  const clearReconnect = () => {
    if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
    if (retryTimer.current) clearInterval(retryTimer.current);
    reconnectTimer.current = null;
    retryTimer.current = null;
  };

  /** Closes the connection and microphone; `message` stays on screen for a moment. */
  const cleanup = useCallback((message: string | null = null) => {
    attempt.current++;
    if (ringTimer.current) clearTimeout(ringTimer.current);
    ringTimer.current = null;
    if (flushTimer.current) clearTimeout(flushTimer.current);
    flushTimer.current = null;
    clearReconnect();
    pc.current?.close();
    pc.current = null;
    local.current?.getTracks().forEach((t) => t.stop());
    local.current = null;
    if (remote.current) remote.current.srcObject = null;
    if (callId.current) {
      ignored.current.add(callId.current);
      nativeCall.update(callId.current, "ended");
    }
    callId.current = null;
    role.current = null;
    fallback.current = null;
    described.current = false;
    outbox.current = [];
    appliedRemote.current = 0;
    laterRemote.current = [];
    wasConnected.current = false;
    restartSeq.current = 0;
    restartApplied.current = 0;
    restarting.current = false;
    setCall(null);
    setMuted(false);
    setSince(null);
    setMinimised(false);
    setSpeaker(false);
    go("idle");
    setNotice(message);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  /** Sends the candidates waiting to go (in batches, once the call has an id). */
  const flush = async () => {
    const id = callId.current;
    if (!id || flushing.current || !outbox.current.length) return;
    flushing.current = true;
    const batch = outbox.current.splice(0, CALL_CANDIDATES_BATCH);
    try {
      await callCandidatesAction(id, batch);
    } finally {
      flushing.current = false;
    }
    if (outbox.current.length && callId.current === id) scheduleFlush();
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const scheduleFlush = () => {
    if (flushTimer.current) return;
    flushTimer.current = setTimeout(() => {
      flushTimer.current = null;
      void flushRef.current();
    }, 250);
  };

  /** Adds the other side's candidates not added yet; ones for a description that hasn't arrived wait for it. */
  const applyCandidates = async (conn: RTCPeerConnection, list: CallCandidate[], retry = false) => {
    if (!conn.remoteDescription) return;
    const next = retry ? laterRemote.current.splice(0) : list.slice(appliedRemote.current);
    if (!retry) appliedRemote.current = list.length;
    for (const c of next) {
      try {
        await conn.addIceCandidate(c);
      } catch {
        // From a reconnect whose description isn't here yet (a newer username fragment): try again after it is.
        if (!retry && c.usernameFragment) laterRemote.current.push(c);
      }
    }
  };

  /** Ends a call whose connection never came up or didn't come back. */
  const giveUp = (detail: CallEndDetail) => {
    const id = callId.current;
    if (id) void endCallAction(id, "failed", detail);
    cleanup(detail === "dropped" ? "The call dropped and couldn't reconnect." : "The call couldn't connect. Check your internet and try again.");
  };
  const giveUpRef = useRef(giveUp);
  giveUpRef.current = giveUp;

  /** The caller restarts ICE: a new offer with fresh routes; the callee answers it (see refresh). */
  const restartIce = async () => {
    const conn = pc.current;
    const id = callId.current;
    if (!conn || !id || role.current !== "caller" || restarting.current || conn.connectionState === "closed") return;
    restarting.current = true;
    try {
      // An earlier restart offer that never got its answer is withdrawn first.
      if (conn.signalingState === "have-local-offer") await conn.setLocalDescription({ type: "rollback" });
      described.current = false;
      conn.restartIce();
      await conn.setLocalDescription(await conn.createOffer({ iceRestart: true }));
      await gathered(conn, 1500);
      const sdp = conn.localDescription?.sdp ?? "";
      described.current = true;
      const r = await restartCallAction(id, null, sdp);
      if (r.ok && callId.current === id) restartSeq.current = r.data;
      scheduleFlush();
    } catch {
      described.current = true;
    } finally {
      restarting.current = false;
    }
  };
  const restartRef = useRef(restartIce);
  restartRef.current = restartIce;

  /** The connection dropped after it was up: "Reconnecting…" for up to 10 s (a little longer for the callee). */
  const beginReconnect = (now: boolean) => {
    if (phaseRef.current !== "reconnecting") go("reconnecting");
    if (!reconnectTimer.current) {
      reconnectTimer.current = setTimeout(() => giveUpRef.current("dropped"), CALL_RECONNECT_MS + (role.current === "callee" ? 3000 : 0));
    }
    if (role.current !== "caller") return;
    // "disconnected" often comes back by itself within a moment; "failed" never does.
    const stillDown = () => phaseRef.current === "reconnecting" && !!pc.current && pc.current.connectionState !== "connected";
    if (now) void restartRef.current();
    else setTimeout(() => stillDown() && void restartRef.current(), 2000);
    // Each try takes a few seconds to reach the callee and back; another follows if the first didn't work.
    if (!retryTimer.current) retryTimer.current = setInterval(() => stillDown() && void restartRef.current(), 5000);
  };

  /** A connection with the microphone on, for either side; stops (and lets the microphone go) if the call was closed meanwhile. */
  const connect = async (n: number): Promise<RTCPeerConnection> => {
    const ice = await callIceAction();
    const servers: IceServer[] = ice.ok ? ice.data : [{ urls: "stun:stun.l.google.com:19302" }];
    let stream: MediaStream;
    try {
      stream = await callMicrophone({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      throw new Error("Allow the microphone to make or take calls.");
    }
    if (n !== attempt.current) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("The call was cancelled.");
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
    conn.onicecandidate = (e) => {
      // Routes found before the description went out are in it; later ones are sent on their own.
      if (conn !== pc.current || !e.candidate?.candidate || !described.current) return;
      const c = e.candidate.toJSON();
      outbox.current.push({ candidate: c.candidate ?? "", sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null, usernameFragment: c.usernameFragment ?? null });
      scheduleFlush();
    };
    conn.onconnectionstatechange = () => {
      if (conn !== pc.current) return;
      const state = conn.connectionState;
      if (state === "connected") {
        wasConnected.current = true;
        clearReconnect();
        go("connected");
        setSince((s) => s ?? Date.now());
        const id = callId.current;
        if (id) void relayedNow(conn).then((relayed) => (callId.current === id ? callConnectedAction(id, relayed) : undefined));
      } else if (state === "disconnected" || state === "failed") {
        if (wasConnected.current) beginReconnect(state === "failed");
        else if (state === "failed") giveUpRef.current("no_route");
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
        cleanup(
          p === "incoming" ? "Missed call." :
          c.status === "declined" ? "They can't take the call right now." :
          c.endReason === "dropped" ? "The call dropped." :
          c.endReason === "no_route" ? "The call couldn't connect." :
          "Call ended.",
        );
      }
      return;
    }
    const conn = pc.current;
    if (!conn) return;
    if (c.status === "accepted" && c.role === "caller" && c.answer && !conn.remoteDescription && !settingAnswer.current) {
      if (ringTimer.current) clearTimeout(ringTimer.current);
      go("connecting");
      settingAnswer.current = true;
      try {
        await conn.setRemoteDescription({ type: "answer", sdp: c.answer });
      } catch {
        void endCallAction(id, "failed", "no_route");
        return cleanup("The call couldn't connect.");
      } finally {
        settingAnswer.current = false;
      }
    }
    if (id !== callId.current) return;
    await applyCandidates(conn, c.candidates);
    const restart = c.status === "accepted" ? c.restart : null;
    if (!restart) return;
    if (c.role === "caller" && restart.answer && restart.seq === restartSeq.current && restartApplied.current < restart.seq && conn.signalingState === "have-local-offer") {
      restartApplied.current = restart.seq;
      try {
        await conn.setRemoteDescription({ type: "answer", sdp: restart.answer });
        await applyCandidates(conn, c.candidates, true);
      } catch {
        // A newer restart follows (the retry timer).
      }
    } else if (c.role === "callee" && restart.offer && restart.seq > restartSeq.current && !restarting.current) {
      restartSeq.current = restart.seq;
      restarting.current = true;
      try {
        described.current = false;
        await conn.setRemoteDescription({ type: "offer", sdp: restart.offer });
        await applyCandidates(conn, c.candidates, true);
        await conn.setLocalDescription(await conn.createAnswer());
        await gathered(conn, 1500);
        const sdp = conn.localDescription?.sdp ?? "";
        described.current = true;
        if (callId.current === id) await restartCallAction(id, restart.seq, sdp);
        scheduleFlush();
      } catch {
        described.current = true;
      } finally {
        restarting.current = false;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the engine's refs are stable
  }, [cleanup]);

  // Ringing for me: the Realtime ping, a poll, and the push's ?call= link.
  const checkIncoming = useCallback(async () => {
    if (phaseRef.current !== "idle") return;
    const calls = await fetchIncoming();
    if (!calls || phaseRef.current !== "idle") return;
    const c = calls.find((x) => !ignored.current.has(x.id) && x.status === "ringing" && x.offer);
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

  // The poll behind the ping: every 15 s with Realtime, 5 s without, and at once when the page comes back into view
  // or the network returns (a phone waking up), only while the page is visible.
  useEffect(() => {
    void checkIncoming();
    const check = () => {
      if (document.visibilityState === "visible" && phaseRef.current === "idle") void checkIncoming();
    };
    const t = setInterval(check, connected ? 15_000 : 5_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
    };
  }, [checkIncoming, connected]);

  // While a call is on: read it often (the ping usually arrives first).
  useEffect(() => {
    if (phase === "idle" || phase === "preparing") return;
    const t = setInterval(() => void refresh(), phase === "connected" ? 5000 : 1500);
    return () => clearInterval(t);
  }, [phase, refresh]);

  // The network came back while reconnecting: the caller tries again at once.
  useEffect(() => {
    const online = () => {
      if (phaseRef.current === "reconnecting" && role.current === "caller") void restartRef.current();
    };
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, []);

  // The timer on screen.
  useEffect(() => {
    if (phase === "idle") return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  // Closing the page hangs up (best effort; the database ends forgotten calls on its own). Not when the page is only
  // put aside (kept in the back/forward cache), and not a call still ringing here (it can be answered elsewhere).
  useEffect(() => {
    const leave = (e: PageTransitionEvent) => {
      const id = callId.current;
      if (e.persisted || !id || phaseRef.current === "idle" || phaseRef.current === "incoming") return;
      void endCallAction(id, null, "page_closed");
      nativeCall.update(id, "ended");
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);

  const startOutgoing = async (name: string, start: (offer: string) => ReturnType<typeof startCallAction>, onFallback: Fallback | null, onError: (m: string) => void) => {
    if (phaseRef.current !== "idle") return onError("You're already on a call.");
    setPeer(name);
    setNotice(null);
    go("preparing");
    role.current = "caller";
    const n = ++attempt.current;
    try {
      const conn = await connect(n);
      await conn.setLocalDescription(await conn.createOffer());
      await gathered(conn);
      // Cancelled while setting up: nothing went out yet.
      if (n !== attempt.current) return;
      const sdp = conn.localDescription?.sdp ?? "";
      described.current = true;
      const r = await start(sdp);
      // Cancelled while the call was being started: it's ended at once (the other side stops ringing).
      if (n !== attempt.current) {
        if (r.ok && r.data.ok) void endCallAction(r.data.id);
        return;
      }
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
      scheduleFlush();
      ringTimer.current = setTimeout(() => {
        if (callId.current !== id || phaseRef.current !== "outgoing") return;
        void endCallAction(id, "missed");
        const fb = fallback.current;
        cleanup(fb ? null : "No answer.");
        fb?.("no_answer", `${name.split(" ")[0]} didn't pick up.`);
      }, CALL_RING_TIMEOUT_MS);
    } catch (error) {
      if (n !== attempt.current) return;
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
      callClient: (subAccountId, calleeId, opts) =>
        startOutgoing(opts.name, (offer) => callClientAction(subAccountId, calleeId, offer), null, (m) => (opts.onError ? opts.onError(m) : setNotice(m))),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the engine's refs are stable
    [phase],
  );

  const accept = async () => {
    const c = call;
    if (!c?.offer || phaseRef.current !== "incoming") return;
    go("connecting");
    role.current = "callee";
    const n = attempt.current;
    try {
      const conn = await connect(n);
      await conn.setRemoteDescription({ type: "offer", sdp: c.offer });
      await applyCandidates(conn, c.candidates);
      await conn.setLocalDescription(await conn.createAnswer());
      await gathered(conn);
      const sdp = conn.localDescription?.sdp ?? "";
      described.current = true;
      const r = await answerCallAction(c.id, sdp);
      if (!r.ok) throw new Error(r.error);
      scheduleFlush();
    } catch (error) {
      if (n !== attempt.current) return;
      cleanup(error instanceof Error ? error.message : "The call couldn't connect.");
    }
  };
  const acceptRef = useRef(accept);
  acceptRef.current = accept;

  /** Answers the call a tapped notification was for (the "?call=<id>" link). */
  const openCall = async (id: string): Promise<void> => {
    if (callId.current === id) return phaseRef.current === "incoming" ? acceptRef.current() : undefined;
    // Not taken here: the phone's call screen, if it was answered there, closes too.
    if (phaseRef.current !== "idle") return nativeCall.update(id, "ended");
    const r = await getCallAction(id);
    if (callId.current === id) return openCallRef.current(id); // it started ringing in the page meanwhile
    const c = r.ok ? r.data : null;
    if (!c || c.role !== "callee" || c.status !== "ringing" || !c.offer || phaseRef.current !== "idle") {
      nativeCall.update(id, "ended");
      if (c && c.status !== "ringing") setNotice("That call has ended.");
      return;
    }
    callId.current = c.id;
    setCall(c);
    setPeer(c.direction === "to_agency" ? `${c.caller.name} · ${c.clientName}` : c.caller.name);
    go("incoming");
    await acceptRef.current();
  };
  const openCallRef = useRef(openCall);
  openCallRef.current = openCall;

  // A push opened the page at "...?call=<id>": answer that call (once).
  useEffect(() => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("call");
    if (!id) return nativeCall.idle();
    url.searchParams.delete("call");
    window.history.replaceState(window.history.state, "", url);
    void openCallRef.current(id);
  }, []);

  // A notification tapped while this page is open: the service worker hands its link here instead of reloading the
  // page (which would cut a call off). Calls are answered in place; other links open without a reload, unless a call
  // is on and the link is in the other layout (moving there would end it).
  // The ASR CRM phone app hands over its tapped notifications the same way (native-app-bridge.tsx).
  useEffect(() => {
    const open = (link: string): boolean => {
      let url: URL;
      try {
        url = new URL(link, window.location.origin);
      } catch {
        return false;
      }
      if (url.origin !== window.location.origin) return false;
      const id = url.searchParams.get("call");
      if (id) {
        void openCallRef.current(id);
        return true;
      }
      const onCall = phaseRef.current !== "idle";
      if (onCall && layoutRoot(url.pathname) !== layoutRoot(window.location.pathname)) return true;
      router.push(url.pathname + url.search + url.hash);
      return true;
    };
    const onApp = (e: Event) => {
      const link = (e as CustomEvent<{ url?: unknown }>).detail?.url;
      if (typeof link === "string" && open(link)) e.preventDefault();
    };
    window.addEventListener(OPEN_EVENT, onApp);
    const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; url?: unknown } | null;
      if (!d || d.type !== "asr-open" || typeof d.url !== "string") return;
      e.ports[0]?.postMessage({ handled: open(d.url) });
    };
    sw?.addEventListener("message", onMessage);
    sw?.startMessages?.();
    return () => {
      window.removeEventListener(OPEN_EVENT, onApp);
      sw?.removeEventListener("message", onMessage);
    };
  }, [router]);

  /** Cancel, Decline or Hang up: works in every state, including while the call is still being set up. */
  const hangUp = () => {
    const id = callId.current;
    const p = phaseRef.current;
    if (id) void endCallAction(id);
    cleanup(p === "incoming" ? null : p === "preparing" || p === "outgoing" ? "Call cancelled." : "Call ended.");
  };
  /** Declines and posts a short message in the client's chat instead. */
  const declineWithMessage = async (text: string) => {
    const id = callId.current;
    if (!id || phaseRef.current !== "incoming") return;
    cleanup(null);
    const r = await declineWithMessageAction(id, text);
    setNotice(r.ok ? "Declined. Your message was sent in the chat." : r.error);
  };

  // The full-screen call gets its own history entry, so the phone's Back button minimises it instead of leaving the
  // page; it's taken off again when the call ends.
  const active = phase !== "idle";
  useEffect(() => {
    if (!active || minimised) return;
    window.history.pushState({ ...(window.history.state ?? {}), asrCallScreen: true }, "");
    const onPop = () => setMinimised(true);
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if ((window.history.state as { asrCallScreen?: boolean } | null)?.asrCallScreen) window.history.back();
    };
  }, [active, minimised]);

  const mute = (next: boolean) => {
    local.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
    setMuted(next);
  };
  const toggleMute = () => {
    mute(!muted);
    if (callId.current) nativeCall.setMuted(callId.current, !muted);
  };

  // The phone's own call screen, in the phone app: what the person did there, and how the call is going here.
  const phone = useRef({ hangUp, mute });
  phone.current = { hangUp, mute };
  useEffect(() => {
    if (!nativeCalls()) return;
    const stops = [
      onNativeCall<{ callId: string }>("ringing", (e) => setOnPhone(e.callId)),
      onNativeCall<{ callId: string }>("ended", (e) => {
        setOnPhone(null);
        if (e.callId === callId.current) phone.current.hangUp();
        else ignored.current.add(e.callId); // declined before it showed here
      }),
      onNativeCall<{ callId: string; muted: boolean }>("muted", (e) => e.callId === callId.current && phone.current.mute(e.muted)),
      // The phone gave the call its sound (after answering on the lock screen): start it again if it was held back.
      onNativeCall("audio", () => remote.current?.srcObject && void remote.current.play().catch(() => undefined)),
    ];
    void nativeCallInfo().then((info) => info?.callId && setOnPhone(info.callId));
    return () => stops.forEach((stop) => stop());
  }, []);
  const mine = call?.role === "callee" ? call.id : null;
  const taken = phase === "connecting" ? "active" : phase === "connected" || phase === "reconnecting" ? "connected" : null;
  useEffect(() => {
    if (mine && taken) nativeCall.update(mine, taken);
  }, [mine, taken]);
  const phoneHasIt = !!call && onPhone === call.id;
  const phoneRings = phase === "incoming" && (phoneHasIt || (!!nativeCalls() && document.visibilityState === "hidden"));

  useCallSound(phase === "incoming" && !phoneRings ? "ring" : phase === "outgoing" ? "ringback" : null);
  useWakeLock(phase === "outgoing" || phase === "connecting" || phase === "connected" || phase === "reconnecting");
  useRingTitle(phase === "incoming" ? `📞 ${peer.split(" · ")[0] || "Someone"} is calling` : null);
  const [peerName, peerSubtitle] = (() => {
    const [n, sub] = peer.split(" · ");
    if (sub) return [n!, sub];
    // The client's people see their Account Manager; the team sees the client's name under the person's.
    return [peer, call ? (call.role === "caller" ? (call.direction === "to_agency" ? "Account Manager" : call.clientName) : call.direction === "to_client" ? "Account Manager" : call.clientName) : ""];
  })();
  const elapsed = since ? formatCallDuration(Date.now() - since) : null;
  const ringing = call ? formatCallDuration(Date.now() - new Date(call.createdAt).getTime()) : "";

  return (
    <CallsContext.Provider value={api}>
      {children}
      {/* The other side's voice. */}
      <audio ref={remote} autoPlay className="hidden" />
      {phase !== "idle" ? (
        <CallScreen
          phase={phase}
          name={peerName}
          subtitle={peerSubtitle}
          incomingLabel={call?.direction === "to_client" && call.callbackId ? "is calling you back" : "is calling"}
          elapsed={elapsed}
          ringingFor={ringing}
          muted={muted}
          minimised={minimised}
          onMinimise={() => setMinimised(true)}
          onRestore={() => setMinimised(false)}
          onAccept={() => {
            setMinimised(false);
            void accept();
          }}
          onDecline={hangUp}
          onDeclineWithMessage={(text) => void declineWithMessage(text)}
          onHangUp={hangUp}
          onToggleMute={toggleMute}
          speaker={phoneHasIt ? speaker : null}
          onToggleSpeaker={() => {
            nativeCall.setSpeaker(!speaker);
            setSpeaker(!speaker);
          }}
        />
      ) : notice ? (
        <div role="status" className="fixed right-4 bottom-4 z-50 max-w-sm rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink shadow-lg">
          {notice}
        </div>
      ) : null}
    </CallsContext.Provider>
  );
}
