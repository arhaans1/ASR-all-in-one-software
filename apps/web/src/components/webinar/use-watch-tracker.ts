"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";

type WatchEvent = "play" | "beat" | "pause" | "end" | "leave";

const newSessionId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (Number(c) ^ (Math.random() * 16) >> (Number(c) / 4)).toString(16));

/**
 * Watch time for the native webinar room. Counts seconds only while the video is playing and the page
 * is visible, and sends them to /api/webinars/watch about every 30 seconds, on pause and end, when the
 * tab is hidden and when the page closes (with sendBeacon so it isn't lost). Each page load is its own
 * session, so a rejoin shows up as one. `position()` is where the session is (live time or the replay
 * position); jumps ahead of more than 15 seconds count as skips.
 */
export function useWatchTracker({ token, active, playing, position }: { token: string; active: boolean; playing: boolean; position: () => number }) {
  const sid = useMemo(newSessionId, []);
  const pending = useRef(0);
  const skips = useRef(0);
  const started = useRef(false);
  const last = useRef<{ t: number; pos: number } | null>(null);
  const state = useRef({ active, playing });
  state.current = { active, playing };
  const positionRef = useRef(position);
  positionRef.current = position;

  const send = useCallback(
    (event: WatchEvent, beacon = false) => {
      const watched = Math.round(pending.current);
      const body = JSON.stringify({ token, sid, event, watched, position: Math.max(0, Math.floor(positionRef.current())), skips: skips.current });
      pending.current -= watched;
      skips.current = 0;
      if (beacon && typeof navigator !== "undefined" && navigator.sendBeacon) {
        if (navigator.sendBeacon("/api/webinars/watch", new Blob([body], { type: "text/plain" }))) return;
      }
      void fetch("/api/webinars/watch", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
    },
    [token, sid],
  );

  // Starting and stopping.
  useEffect(() => {
    if (!active) return;
    if (playing) {
      last.current = { t: Date.now(), pos: positionRef.current() };
      send(started.current ? "beat" : "play");
      started.current = true;
    } else if (started.current) send("pause");
  }, [active, playing, send]);

  // Count the seconds, spot skips, send a beat every 30 seconds watched.
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      const now = Date.now();
      const pos = positionRef.current();
      const prev = last.current;
      last.current = { t: now, pos };
      if (!state.current.playing || document.visibilityState !== "visible" || !prev) return;
      const elapsed = Math.min(5, Math.max(0, (now - prev.t) / 1000));
      pending.current += elapsed;
      if (pos - prev.pos > elapsed + 15) skips.current += 1;
      if (pending.current >= 30) send("beat");
    }, 1000);
    return () => clearInterval(id);
  }, [active, send]);

  // Hidden tab or closing the page: send what's counted.
  useEffect(() => {
    if (!active) return;
    const hide = () => {
      if (document.visibilityState === "hidden" && started.current) send("pause", true);
    };
    const leave = () => {
      if (started.current) send("leave", true);
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
    };
  }, [active, send]);

  /** The video reached its end. */
  const ended = useCallback(() => {
    if (started.current) send("end");
  }, [send]);
  return { ended };
}
