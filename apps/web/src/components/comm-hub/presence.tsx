"use client";

import { COMM_BEAT_MS, commOnline, commSeenLabel, type CommSeen } from "@asr/core/comm-hub-client";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui";
import { commSeen } from "./browser-rpc";

/**
 * Online and last seen (docs/COMM-HUB.md "Online and last seen"): a timestamp, no Realtime Presence. One heartbeat for
 * the whole page, every 60 s, only while Team Chat or the Client Hub is open and its tab is visible.
 */
type Here = { me: string; agencyId: string; topicId: string | null; onSeen?: (s: CommSeen) => void };
const here = new Set<Here>();
let timer: ReturnType<typeof setInterval> | null = null;
/** The server's time at the last answer, and ours then: the two clocks can differ. */
let clock: { server: number; local: number } | null = null;
let soon: ReturnType<typeof setTimeout> | null = null;

function beat() {
  if (document.visibilityState !== "visible") return;
  const list = [...here];
  const at = list.filter((h) => h.topicId).at(-1) ?? list.at(-1);
  if (!at) return;
  void commSeen(at.me, at.agencyId, at.topicId).then((s) => {
    if (!s) return;
    clock = { server: Date.parse(s.now), local: Date.now() };
    at.onSeen?.(s);
  });
}
/** In a moment, so the page and its chat opening together (or a quick topic switch) are one beat. */
function beatSoon() {
  if (soon) return;
  soon = setTimeout(() => {
    soon = null;
    beat();
  }, 150);
}
const onVisible = () => document.visibilityState === "visible" && beatSoon();

function arrive(h: Here) {
  here.add(h);
  if (!timer) {
    timer = setInterval(beat, COMM_BEAT_MS);
    document.addEventListener("visibilitychange", onVisible);
  }
  beatSoon();
  return () => {
    here.delete(h);
    if (here.size || !timer) return;
    clearInterval(timer);
    timer = null;
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/** `onSeen`: each beat's answer, when the others in the open chat were last seen. */
export function useCommPresence(me: string, agencyId: string, topicId: string | null, onSeen?: (s: CommSeen) => void) {
  const latest = useRef(onSeen);
  latest.current = onSeen;
  useEffect(() => arrive({ me, agencyId, topicId, onSeen: (s) => latest.current?.(s) }), [me, agencyId, topicId]);
}
/** On every Team Chat and Client Hub page, also the ones without an open chat. */
export function CommPresence({ me, agencyId }: { me: string; agencyId: string }) {
  useCommPresence(me, agencyId, null);
  return null;
}

/**
 * The time to judge "Online" by. Between two beats that's the last beat's: someone online then stays so until the next
 * answer, instead of flickering to "Last seen" just before it. With no fresh answer (offline, a sleeping tab), it's now.
 */
const judged = () => {
  if (!clock) return Date.now();
  const since = Date.now() - clock.local;
  return clock.server + (since < COMM_BEAT_MS + 15_000 ? 0 : since);
};
/** That time, looked at every 10 s. Null on the server: last seen is in the reader's own time zone. */
export function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(judged());
    const t = setInterval(() => setNow(judged()), 10_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Green while online, grey otherwise: everyone gets one. */
export function PresenceDot({ online }: { online: boolean }) {
  return <span className={cn("absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface", online ? "bg-success" : "bg-subtle")} data-presence={online ? "online" : "offline"} aria-hidden />;
}

/** "Online" or "Last seen today at 2:15 pm". */
export function SeenLabel({ lastSeenAt, now, self = false, className }: { lastSeenAt: string | null | undefined; now: number | null; self?: boolean; className?: string }) {
  if (now === null) return null;
  const on = self || commOnline(lastSeenAt, now);
  return <span className={cn(on ? "text-success" : "text-muted", className)} data-seen={on ? "online" : "offline"}>{self ? "Online" : commSeenLabel(lastSeenAt, { now })}</span>;
}
