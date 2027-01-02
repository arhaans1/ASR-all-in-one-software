"use client";

import type { VoiceRing } from "@asr/core/voice-agent-client";
import {
  CALL_CANDIDATES_BATCH,
  CALL_RECONNECT_MS,
  CALL_RING_TIMEOUT_MS,
  formatCallDuration,
  inviteLabel,
  namesOf,
  type CallCandidate,
  type CallEndDetail,
  type CallInvite,
  type CallInvitee,
  type CallRoomView,
  type CallView,
  type IceServer,
} from "@asr/core/comm-calls-client";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  acceptInviteAction,
  addToCallAction,
  answerCallAction,
  callBackAction,
  callClientAction,
  callCandidatesAction,
  callConnectedAction,
  callIceAction,
  callInviteesAction,
  endCallAction,
  getCallAction,
  joinHuddleAction,
  joinRoomAction,
  roomCameraAction,
  startMyTeamCallAction,
  restartCallAction,
  declineWithMessageAction,
  startCallAction,
  startTeamCallAction,
  startWorkspaceCallAction,
} from "./actions";
import { OPEN_EVENT } from "@/lib/native-bridge";
import { callMicrophone, nativeCall, nativeCallInfo, nativeCalls, onNativeCall } from "@/lib/native-calls";
import { useCallSound, useSpeaking } from "./call-audio";
import { useMyTeamChannel } from "@/components/comm-hub/my-team-live";
import { CallScreen, type ScreenPerson } from "./call-screen";
import { useCallRecorder } from "./call-recorder";
import { CallMesh, leaveRoomNow, type MeshPeer } from "./mesh";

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
 * Calls with more people (docs/COMM-HUB.md "Group calls, huddles and team calls") are a "room" run by mesh.ts: a call to
 * a teammate, a huddle, or a client call someone was added to. In the last, the first two keep the connection they have
 * and only reach the others through the room; if theirs ends while the room goes on, the room links them too.
 *
 * In the phone app the phone itself rings (CallKit, ConnectionService; native-calls.ts): this page then stays quiet,
 * takes the call answered there, and tells the phone's call screen how the call is going.
 */

type Phase = "idle" | "preparing" | "outgoing" | "incoming" | "connecting" | "connected" | "reconnecting";
type Fallback = (reason: "unavailable" | "no_answer", message: string) => void;
type CallsApi = {
  /** A client calls one of the people who take their calls (no `calleeId`: their Account Manager). `onFallback` offers a callback or voice note when they can't answer. */
  placeCall: (subAccountId: string, opts: { name: string; calleeId?: string | null; manager?: boolean; onFallback?: Fallback }) => Promise<void>;
  /** The team calls back the person who asked (a callback card's "Call back now"). */
  callBack: (callbackId: string, opts: { name: string; onError?: (message: string) => void }) => Promise<void>;
  /** The team calls one of the client's people (the chat's Call button, a call line's or the Calls tab's Call back). */
  callClient: (subAccountId: string, calleeId: string, opts: { name: string; onError?: (message: string) => void }) => Promise<void>;
  /** The agency's team calls a teammate. */
  callTeammate: (agencyId: string, userId: string, opts: { name: string; onError?: (message: string) => void }) => Promise<void>;
  /** Someone calls a person on their own client account (My team), with the camera on from the start or not. */
  callMember: (subAccountId: string, userId: string, opts: { name: string; video?: boolean; onError?: (message: string) => void }) => Promise<void>;
  /** Someone on an internal workspace calls its team: one person (a 1:1 call) or several (a group call). */
  callWorkspace: (subAccountId: string, people: { id: string; name: string }[], opts?: { video?: boolean; onError?: (message: string) => void }) => Promise<void>;
  /** Starts or joins an internal chat's huddle. */
  joinHuddle: (conversationId: string, opts: { title: string; onError?: (message: string) => void }) => Promise<void>;
  /** The chat whose huddle this page is in. */
  huddleIn: string | null;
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
export function useRingTitle(text: string | null) {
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

/** The voice Account Manager is calling: its own dock (voice-agent/voice-dock.tsx) shows and takes it. `accept`: they answered on a notification. */
export const VOICE_RING_EVENT = "asr-voice-ring";
const voiceRing = (ring: VoiceRing, accept: boolean): void => void window.dispatchEvent(new CustomEvent(VOICE_RING_EVENT, { detail: { ring, accept } }));

/** What rings for me, by GET (not a server action, which would queue the page's own saves behind each poll). */
export async function fetchIncoming(): Promise<{ calls: CallView[]; invites: CallInvite[]; voice: VoiceRing | null } | null> {
  try {
    const res = await fetch("/api/comm-calls/incoming?rooms=1", { cache: "no-store", headers: { accept: "application/json" } });
    if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return null;
    const r = (await res.json()) as { calls?: unknown; invites?: unknown; voice?: VoiceRing | null } | null;
    return Array.isArray(r?.calls) && Array.isArray(r?.invites) ? { calls: r.calls as CallView[], invites: r.invites as CallInvite[], voice: r.voice ?? null } : null;
  } catch {
    return null;
  }
}

/** One person's voice. */
function PeerAudio({ stream, muted }: { stream: MediaStream; muted: boolean }) {
  const el = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (!el.current) return;
    el.current.srcObject = stream;
    void el.current.play().catch(() => undefined);
  }, [stream]);
  return <audio ref={el} autoPlay muted={muted} className="hidden" data-peer-audio />;
}

/** How long a call to a teammate may take to connect, or to come back, before it's given up. */
const TEAM_CALL_GIVE_UP_MS = 30_000;

/** What a camera sends: small, since on a call with more people it goes to each of them. */
const CAMERA: MediaStreamConstraints = { video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 }, facingMode: "user" } };

/** `myTeam`: the person is one of a client account's own, whose My team calls ping on a channel only they can join. */
export function CallDock({ me, myTeam = false, children }: { me: string; myTeam?: boolean; children: ReactNode }) {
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
  // Calls with more people: the room, this page's connections on it, and a ring into one.
  const [room, setRoom] = useState<CallRoomView | null>(null);
  const [peers, setPeers] = useState<MeshPeer[]>([]);
  const [invite, setInvite] = useState<CallInvite | null>(null);
  const [voices, setVoices] = useState<{ mine: MediaStream | null; theirs: MediaStream | null }>({ mine: null, theirs: null });
  const [soundOff, setSoundOff] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** This page's camera while it's on (My team calls). */
  const [camera, setCamera] = useState<MediaStream | null>(null);
  const cameraRef = useRef<MediaStream | null>(null);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const roomSession = useRef<string | null>(null);
  const mesh = useRef<CallMesh | null>(null);
  const inviteRef = useRef<CallInvite | null>(null);
  const joiningRoom = useRef(false);
  const ice = useRef<IceServer[]>([]);
  const ringAt = useRef(0);
  const mutedRef = useRef(false);
  /** The id the phone's own call screen has for this call: a client call's, or a ring's into a room. */
  const phoneId = useRef<string | null>(null);
  const [answering, setAnswering] = useState<string | null>(null);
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

  /** Lets go of the client call's own connection (its room, if any, goes on). */
  const resetBase = () => {
    if (ringTimer.current) clearTimeout(ringTimer.current);
    ringTimer.current = null;
    if (flushTimer.current) clearTimeout(flushTimer.current);
    flushTimer.current = null;
    clearReconnect();
    pc.current?.close();
    pc.current = null;
    if (remote.current) remote.current.srcObject = null;
    if (callId.current) ignored.current.add(callId.current);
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
  };

  /** Closes the connections and microphone; `message` stays on screen for a moment. */
  const cleanup = useCallback((message: string | null = null) => {
    attempt.current++;
    const phoneCall = phoneId.current ?? callId.current;
    if (phoneCall) {
      ignored.current.add(phoneCall);
      nativeCall.update(phoneCall, "ended");
    }
    phoneId.current = null;
    resetBase();
    mesh.current?.stop();
    mesh.current = null;
    joiningRoom.current = false;
    inviteRef.current = null;
    local.current?.getTracks().forEach((t) => t.stop());
    local.current = null;
    cameraRef.current?.getTracks().forEach((t) => t.stop());
    cameraRef.current = null;
    roomSession.current = null;
    setCamera(null);
    setCameraBusy(false);
    setCameraError(null);
    mutedRef.current = false;
    setRoom(null);
    setPeers([]);
    setInvite(null);
    setAnswering(null);
    setVoices({ mine: null, theirs: null });
    setSoundOff(false);
    setMuted(false);
    setSince(null);
    setMinimised(false);
    setSpeaker(false);
    go("idle");
    setNotice(message);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the engine's refs are stable
  }, []);

  // ── Calls with more people ──
  /** What a room's people and connections mean for the screen (while a client call is on, that decides). */
  const showRoom = (view: CallRoomView, list: MeshPeer[]) => {
    setRoom(view);
    setPeers(list);
    if (callId.current) return;
    const others = view.people.filter((p) => p.id !== me && p.state === "joined");
    const up = list.some((p) => p.state === "connected");
    if (others.length && ringTimer.current) {
      clearTimeout(ringTimer.current);
      ringTimer.current = null;
    }
    // A group call nobody has picked up yet keeps ringing; a huddle, or a call the others left, just waits.
    const ringing = view.kind === "direct" || (view.kind === "group" && phaseRef.current === "outgoing");
    if (up || (!others.length && !ringing)) {
      if (phaseRef.current !== "connected") go("connected");
      setSince((s) => s ?? Date.now());
    } else if (others.length) {
      const p = phaseRef.current;
      if (p === "connected" || p === "reconnecting") {
        if (view.kind === "direct" && p !== "reconnecting") go("reconnecting");
      } else if (p !== "connecting") go("connecting");
    }
  };
  const roomOver = (r: { moved: boolean; answer: string | null }) => {
    const direct = phaseRef.current === "outgoing";
    mesh.current = null;
    if (callId.current) {
      // The two's own call goes on here; whatever ended it says so there.
      setRoom(null);
      setPeers([]);
      return;
    }
    cleanup(
      r.moved ? "You're on this call on another page." :
      direct && r.answer === "declined" ? "They can't take the call right now." :
      direct ? "No answer." :
      "Call ended.",
    );
  };
  const roomHandlers = useRef({ showRoom, roomOver });
  roomHandlers.current = { showRoom, roomOver };
  const startMesh = (roomId: string, session: string, stream: MediaStream) => {
    const m: CallMesh = new CallMesh({
      roomId,
      session,
      me,
      ice: ice.current,
      stream,
      muted: mutedRef.current,
      onChange: (view, list) => mesh.current === m && roomHandlers.current.showRoom(view, list),
      onOver: (r) => mesh.current === m && roomHandlers.current.roomOver(r),
    });
    mesh.current = m;
    roomSession.current = session;
    m.start();
  };
  /** The camera on or off, on a My team call. The others' pages show it once the server says it's on. */
  const turnCamera = async (on: boolean) => {
    const m = mesh.current;
    const session = roomSession.current;
    if (!m || !session || on === !!cameraRef.current) return;
    const n = attempt.current;
    setCameraBusy(true);
    setCameraError(null);
    try {
      let stream: MediaStream | null = null;
      if (on) {
        stream = await navigator.mediaDevices.getUserMedia(CAMERA);
        if (n !== attempt.current || mesh.current !== m) return stream.getTracks().forEach((t) => t.stop());
        // The device took the camera away (unplugged, or switched off in its settings).
        stream.getVideoTracks()[0]!.onended = () => cameraRef.current === stream && void turnCameraRef.current(false);
      } else cameraRef.current?.getTracks().forEach((t) => t.stop());
      cameraRef.current = stream;
      setCamera(stream);
      m.setCamera(stream?.getVideoTracks()[0] ?? null);
      const r = await roomCameraAction(m.id, session, on);
      if (!r.ok && n === attempt.current) setCameraError(r.error);
      m.poke();
    } catch {
      if (n === attempt.current) setCameraError("Allow the camera to show your video.");
    } finally {
      if (n === attempt.current) setCameraBusy(false);
    }
  };
  const turnCameraRef = useRef(turnCamera);
  turnCameraRef.current = turnCamera;
  /** This client call has someone added to it: this page joins the room, on top of the connection it has. */
  const joinConference = async (roomId: string) => {
    if (mesh.current || joiningRoom.current || !local.current) return;
    joiningRoom.current = true;
    const n = attempt.current;
    const stream = local.current;
    const session = crypto.randomUUID();
    const r = await joinRoomAction(roomId, session);
    if (n !== attempt.current) return void (r.ok && leaveRoomNow(roomId, session));
    joiningRoom.current = false;
    if (r.ok) startMesh(roomId, session, stream); // otherwise the next read of the call tries again
  };
  /** The two's own connection is over but the room goes on: the room carries them from here. */
  const dropBase = () => {
    resetBase();
    setVoices((v) => ({ ...v, theirs: null }));
    mesh.current?.poke();
  };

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
    if (id) void endCallAction(id, "failed", detail).then(() => mesh.current?.poke());
    if (mesh.current) return dropBase();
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

  /** The microphone and the network's addresses; stops (and lets the microphone go) if the call was closed meanwhile. */
  const openMic = async (n: number): Promise<MediaStream> => {
    const found = await callIceAction();
    ice.current = found.ok ? found.data : [{ urls: "stun:stun.l.google.com:19302" }];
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
    setVoices((v) => ({ ...v, mine: stream }));
    return stream;
  };

  /** A connection with the microphone on, for either side of a client call. */
  const connect = async (n: number): Promise<RTCPeerConnection> => {
    const stream = await openMic(n);
    const conn = new RTCPeerConnection({ iceServers: ice.current });
    pc.current = conn;
    stream.getTracks().forEach((t) => conn.addTrack(t, stream));
    conn.ontrack = (e) => {
      if (remote.current) {
        const theirs = e.streams[0] ?? new MediaStream([e.track]);
        remote.current.srcObject = theirs;
        setVoices((v) => ({ ...v, theirs }));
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
    const ring = inviteRef.current;
    if (!id && ring && phaseRef.current === "incoming") {
      // A ring into a room: still ringing?
      const now = await fetchIncoming();
      if (now && phaseRef.current === "incoming" && inviteRef.current?.id === ring.id && !now.invites.some((i) => i.id === ring.id)) cleanup("Missed call.");
      return;
    }
    if (!id) return;
    const r = await getCallAction(id);
    if (!r.ok || id !== callId.current) return;
    const c = r.data;
    if ((!c || ENDED.has(c.status)) && mesh.current) return dropBase();
    if (!c) return cleanup("The call ended.");
    setCall(c);
    if (c.status === "accepted" && c.roomId) void joinConference(c.roomId);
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
  const ringCall = (c: CallView) => {
    callId.current = c.id;
    phoneId.current = c.id;
    setAnswering(c.id);
    setCall(c);
    setPeer(c.direction === "to_agency" ? `${c.caller.name} · ${c.clientName}` : c.caller.name);
    go("incoming");
  };
  const ringInvite = (i: CallInvite) => {
    inviteRef.current = i;
    phoneId.current = i.id;
    setAnswering(i.id);
    setInvite(i);
    setPeer(i.from.name);
    ringAt.current = Date.parse(i.createdAt);
    go("incoming");
  };
  const checkIncoming = useCallback(async () => {
    if (phaseRef.current !== "idle") return;
    const now = await fetchIncoming();
    if (!now || phaseRef.current !== "idle") return;
    const c = now.calls.find((x) => !ignored.current.has(x.id) && x.status === "ringing" && x.offer);
    if (c) return ringCall(c);
    const i = now.invites.find((x) => !ignored.current.has(x.id));
    if (i) return ringInvite(i);
    if (now.voice && !ignored.current.has(now.voice.id)) voiceRing(now.voice, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the engine's refs are stable
  }, []);

  const onPing = (id: string) => {
    if (phaseRef.current === "idle") void checkIncoming();
    else if (id && id === mesh.current?.id) mesh.current.poke();
    else void refresh();
  };
  const connected = useCallChannel(me, onPing);
  useMyTeamChannel(myTeam ? me : null, { onCall: onPing });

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
      mesh.current?.poke();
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
      if (!e.persisted) mesh.current?.leave();
      const id = callId.current;
      if (!e.persisted && !id && phoneId.current && phaseRef.current !== "incoming") nativeCall.update(phoneId.current, "ended");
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

  /** A call to a teammate (rings them), or a huddle (rings nobody): the microphone, then the room. */
  const startRoom = async (name: string, ring: boolean, start: (session: string) => Promise<{ ok: true; room: string } | { ok: false; error: string }>, onError: (m: string) => void) => {
    if (phaseRef.current !== "idle") return onError("You're already on a call.");
    setPeer(name);
    setNotice(null);
    go("preparing");
    const n = ++attempt.current;
    try {
      const stream = await openMic(n);
      const session = crypto.randomUUID();
      const r = await start(session);
      if (n !== attempt.current) return void (r.ok && leaveRoomNow(r.room, session));
      if (!r.ok) throw new Error(r.error);
      ringAt.current = Date.now();
      go(ring ? "outgoing" : "connecting");
      startMesh(r.room, session, stream);
      if (!ring) return;
      ringTimer.current = setTimeout(() => {
        if (n !== attempt.current || phaseRef.current !== "outgoing") return;
        mesh.current?.leave();
        cleanup("No answer.");
      }, CALL_RING_TIMEOUT_MS);
    } catch (error) {
      if (n !== attempt.current) return;
      cleanup(null);
      onError(error instanceof Error ? error.message : "The call couldn't start.");
    }
  };

  // A call to a teammate that never connects, or doesn't come back, is given up (a huddle just waits for people).
  const stuck = !call && room?.kind === "direct" && (phase === "connecting" || phase === "reconnecting") ? phase : null;
  useEffect(() => {
    if (!stuck) return;
    const t = setTimeout(() => {
      mesh.current?.leave();
      cleanup(stuck === "reconnecting" ? "The call dropped and couldn't reconnect." : "The call couldn't connect. Check your internet and try again.");
    }, TEAM_CALL_GIVE_UP_MS);
    return () => clearTimeout(t);
  }, [stuck, cleanup]);

  const huddleIn = room?.kind === "huddle" ? room.conversationId : null;
  const api = useMemo<CallsApi>(
    () => ({
      busy: phase !== "idle",
      huddleIn,
      placeCall: (subAccountId, opts) => {
        setNote(opts.manager === false ? "" : "Account Manager");
        return startOutgoing(opts.name, (offer) => startCallAction(subAccountId, offer, opts.calleeId ?? null), opts.onFallback ?? null, (m) => setNotice(m));
      },
      callBack: (callbackId, opts) =>
        startOutgoing(opts.name, (offer) => callBackAction(callbackId, offer), null, (m) => (opts.onError ? opts.onError(m) : setNotice(m))),
      callClient: (subAccountId, calleeId, opts) =>
        startOutgoing(opts.name, (offer) => callClientAction(subAccountId, calleeId, offer), null, (m) => (opts.onError ? opts.onError(m) : setNotice(m))),
      callTeammate: (agencyId, userId, opts) =>
        startRoom(
          opts.name,
          true,
          async (session) => {
            const r = await startTeamCallAction(agencyId, userId, session);
            return !r.ok ? { ok: false, error: r.error } : r.data.ok ? { ok: true, room: r.data.room } : { ok: false, error: r.data.message };
          },
          (m) => (opts.onError ? opts.onError(m) : setNotice(m)),
        ),
      callMember: (subAccountId, userId, opts) =>
        startRoom(
          opts.name,
          true,
          async (session) => {
            const r = await startMyTeamCallAction(subAccountId, userId, session);
            return !r.ok ? { ok: false, error: r.error } : r.data.ok ? { ok: true, room: r.data.room } : { ok: false, error: r.data.message };
          },
          (m) => (opts.onError ? opts.onError(m) : setNotice(m)),
        ).then(() => (opts.video ? turnCameraRef.current(true) : undefined)),
      callWorkspace: (subAccountId, people, opts) =>
        startRoom(
          namesOf(people.map((p) => p.name)),
          true,
          async (session) => {
            const r = await startWorkspaceCallAction(subAccountId, people.map((p) => p.id), session);
            return !r.ok ? { ok: false, error: r.error } : r.data.ok ? { ok: true, room: r.data.room } : { ok: false, error: r.data.message };
          },
          (m) => (opts?.onError ? opts.onError(m) : setNotice(m)),
        ).then(() => (opts?.video ? turnCameraRef.current(true) : undefined)),
      joinHuddle: (conversationId, opts) =>
        startRoom(
          opts.title,
          false,
          async (session) => {
            const r = await joinHuddleAction(conversationId, session);
            return r.ok ? { ok: true, room: r.data } : { ok: false, error: r.error };
          },
          (m) => (opts.onError ? opts.onError(m) : setNotice(m)),
        ),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the engine's refs are stable
    [phase, huddleIn],
  );

  /** Picks up a ring into a room. */
  const acceptRing = async (i: CallInvite) => {
    if (phaseRef.current !== "incoming") return;
    go("connecting");
    const n = attempt.current;
    try {
      const stream = await openMic(n);
      const session = crypto.randomUUID();
      const r = await acceptInviteAction(i.id, session);
      if (n !== attempt.current) return void (r.ok && leaveRoomNow(r.data, session));
      if (!r.ok) throw new Error(r.error);
      startMesh(r.data, session, stream);
    } catch (error) {
      if (n !== attempt.current) return;
      cleanup(error instanceof Error ? error.message : "The call couldn't connect.");
    }
  };
  const accept = async () => {
    if (inviteRef.current && !callId.current) return acceptRing(inviteRef.current);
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
    if (phoneId.current === id) return phaseRef.current === "incoming" ? acceptRef.current() : undefined;
    // Not taken here: the phone's call screen, if it was answered there, closes too.
    if (phaseRef.current !== "idle") return nativeCall.update(id, "ended");
    const r = await getCallAction(id);
    if (r.ok && !r.data) {
      // Not a client call: a ring into a room.
      const now = await fetchIncoming();
      if (now?.voice?.id === id && phaseRef.current === "idle") return voiceRing(now.voice, true);
      const ring = now?.invites.find((i) => i.id === id);
      if (phoneId.current === id) return openCallRef.current(id);
      if (!ring || phaseRef.current !== "idle") {
        nativeCall.update(id, "ended");
        if (!ring) setNotice("That call has ended.");
        return;
      }
      ringInvite(ring);
      return acceptRef.current();
    }
    if (phoneId.current === id) return openCallRef.current(id); // it started ringing in the page meanwhile
    const c = r.ok ? r.data : null;
    if (!c || c.role !== "callee" || c.status !== "ringing" || !c.offer || phaseRef.current !== "idle") {
      nativeCall.update(id, "ended");
      if (c && c.status !== "ringing") setNotice("That call has ended.");
      return;
    }
    ringCall(c);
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
    const ring = inviteRef.current;
    if (id) void endCallAction(id);
    if (mesh.current) mesh.current.leave();
    else if (!id && ring && p === "incoming") void fetch(`/api/comm-calls/${ring.id}/decline`, { method: "POST", keepalive: true }).catch(() => undefined);
    cleanup(p === "incoming" ? null : p === "preparing" || p === "outgoing" ? "Call cancelled." : room && room.kind !== "direct" ? "You left the call." : "Call ended.");
  };
  /** "+ Add teammate", on the agency's side of a live client call only (the database checks it again). */
  const agencySide = !!call && call.status === "accepted" && (call.direction === "to_agency" ? call.role === "callee" : call.role === "caller");
  const canAdd = room ? room.canAdd : agencySide && (phase === "connected" || phase === "reconnecting");
  const addTo = () => ({ callId: call?.id ?? null, roomId: call ? null : (room?.id ?? null) });
  const loadInvitees = async (): Promise<CallInvitee[] | string> => {
    const { callId: c, roomId } = addTo();
    const r = await callInviteesAction(c, roomId);
    return r.ok ? r.data : r.error;
  };
  const addPerson = async (userId: string): Promise<string | null> => {
    const { callId: c, roomId } = addTo();
    const r = await addToCallAction(c, roomId, userId);
    if (!r.ok) return r.error;
    if (!r.data.ok) return r.data.message;
    if (mesh.current) mesh.current.poke();
    else void refresh();
    return null;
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
    mutedRef.current = next;
    mesh.current?.setMuted(next);
    setMuted(next);
  };
  const toggleMute = () => {
    mute(!muted);
    if (phoneId.current) nativeCall.setMuted(phoneId.current, !muted);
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
        if (e.callId === phoneId.current) phone.current.hangUp();
        else ignored.current.add(e.callId); // declined before it showed here
      }),
      onNativeCall<{ callId: string; muted: boolean }>("muted", (e) => e.callId === phoneId.current && phone.current.mute(e.muted)),
      // The phone gave the call its sound (after answering on the lock screen): start it again if it was held back.
      onNativeCall("audio", () => document.querySelectorAll<HTMLAudioElement>("audio[data-peer-audio], audio[data-call-audio]").forEach((a) => a.srcObject && void a.play().catch(() => undefined))),
    ];
    void nativeCallInfo().then((info) => info?.callId && setOnPhone(info.callId));
    return () => stops.forEach((stop) => stop());
  }, []);
  const taken = phase === "connecting" ? "active" : phase === "connected" || phase === "reconnecting" ? "connected" : null;
  useEffect(() => {
    if (answering && taken) nativeCall.update(answering, taken);
  }, [answering, taken]);
  const phoneHasIt = !!answering && onPhone === answering;
  const phoneRings = phase === "incoming" && (phoneHasIt || (!!nativeCalls() && document.visibilityState === "hidden"));

  useCallSound(phase === "incoming" && !phoneRings ? "ring" : phase === "outgoing" ? "ringback" : null);
  useWakeLock(phase === "outgoing" || phase === "connecting" || phase === "connected" || phase === "reconnecting");
  useRingTitle(phase === "incoming" ? `📞 ${peer.split(" · ")[0] || "Someone"} is calling` : null);
  // Who is on it: each person with how their connection to this page is doing.
  const speaking = useSpeaking({
    ...(room ? { [me]: muted ? null : voices.mine } : {}),
    ...(room && call ? { [call.role === "caller" ? call.callee.id : call.caller.id]: voices.theirs } : {}),
    ...Object.fromEntries(room ? peers.map((p) => [p.id, p.stream]) : []),
  });
  const people: ScreenPerson[] | null = room
    ? [...room.people].sort((a, b) => Number(b.id === me) - Number(a.id === me)).map((p) => ({
        id: p.id,
        name: p.id === me ? "You" : p.name,
        face: p.name,
        client: p.side === "client",
        muted: p.muted && p.state === "joined",
        speaking: speaking.has(p.id) && !p.muted,
        video: p.id === me ? camera : p.camera ? (peers.find((x) => x.id === p.id)?.video ?? null) : null,
        state:
          p.state !== "joined" ? p.state :
          p.id === me || (p.onCall && phase === "connected") ? "connected" :
          p.onCall ? "connecting" :
          (peers.find((x) => x.id === p.id)?.state ?? "connecting"),
      }))
    : null;
  // The call's recording (docs/COMM-HUB.md "Call recordings"): client calls only, made on the agency's side.
  const live = phase === "connected" || phase === "reconnecting";
  const recording = useCallRecorder({
    callId: call?.id ?? (room?.kind === "conference" ? room.callId : null),
    state: call?.recording ?? room?.recording ?? null,
    live,
    streams: [voices.mine, voices.theirs, ...peers.map((p) => p.stream)],
    onChange: () => (callId.current ? void refresh() : mesh.current?.poke()),
  });
  const others = room?.people.filter((p) => p.id !== me && p.state === "joined").map((p) => p.name) ?? [];
  const [peerName, peerSubtitle] = (() => {
    if (room && room.kind !== "direct") {
      const who = room.kind === "huddle" ? (room.title ?? "Huddle") : namesOf(others) || peer.split(" · ")[0]!;
      return [who, room.kind === "huddle" ? "Huddle" : room.side === "agency" ? (room.title ?? "") : ""];
    }
    if (invite) return [invite.from.name, invite.kind === "direct" ? "Team call" : invite.kind === "group" ? "Group call" : invite.kind === "huddle" ? "Huddle" : ""];
    const [n, sub] = peer.split(" · ");
    if (sub) return [n!, sub];
    // The client's people see their Account Manager; the team sees the client's name under the person's.
    return [peer, call ? (call.role === "caller" ? (call.direction === "to_agency" ? (note ?? "") : call.clientName) : call.direction === "to_client" ? "Account Manager" : call.clientName) : room ? "Team call" : ""];
  })();
  const elapsed = since ? formatCallDuration(Date.now() - since) : null;
  const ringing = call ? formatCallDuration(Date.now() - new Date(call.createdAt).getTime()) : ringAt.current ? formatCallDuration(Date.now() - ringAt.current) : "";

  return (
    <CallsContext.Provider value={api}>
      {children}
      {/* The other side's voice. */}
      <audio ref={remote} autoPlay muted={soundOff} className="hidden" data-call-audio />
      {/* And everyone else's, on a call with more people. */}
      {peers.map((p) => (p.stream ? <PeerAudio key={p.id} stream={p.stream} muted={soundOff} /> : null))}
      {phase !== "idle" ? (
        <CallScreen
          phase={phase}
          name={peerName}
          subtitle={peerSubtitle}
          incomingLabel={invite ? inviteLabel(invite) : call?.direction === "to_client" && call.callbackId ? "is calling you back" : "is calling"}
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
          onDeclineWithMessage={invite ? null : (text) => void declineWithMessage(text)}
          recording={recording}
          camera={room?.side === "account" ? { on: !!camera, busy: cameraBusy, error: cameraError, onToggle: () => void turnCamera(!camera) } : null}
          faces={room?.side === "account" && room.kind === "direct" ? { theirs: people?.find((p) => p.id !== me)?.video ?? null, mine: camera } : null}
          kind={room?.kind ?? (invite?.kind === "conference" || invite?.kind === "group" ? invite.kind : null)}
          people={room && room.kind !== "direct" ? people : null}
          add={canAdd ? { label: room?.side === "account" ? "Add people" : "Add teammate", load: loadInvitees, add: addPerson } : null}
          onHangUp={hangUp}
          onToggleMute={toggleMute}
          speaker={phoneHasIt ? speaker : room ? !soundOff : null}
          onToggleSpeaker={() => {
            // In a browser it turns the others' sound off and on; the phone app switches the loudspeaker.
            if (!phoneHasIt) return setSoundOff(!soundOff);
            nativeCall.setSpeaker(!speaker);
            setSpeaker(!speaker);
          }}
        />
      ) : notice ? (
        <div role="status" className="fixed right-4 bottom-[calc(1rem+var(--bottom-tabs,0px))] z-50 max-w-sm rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink shadow-lg">
          {notice}
        </div>
      ) : null}
    </CallsContext.Provider>
  );
}
