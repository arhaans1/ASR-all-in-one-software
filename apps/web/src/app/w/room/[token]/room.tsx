"use client";

import { videoEmbed } from "@asr/core/course-video";
import { roomState } from "@asr/core/webinar-schedule";
import type { WebinarRoom } from "@asr/core";
import { Play } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

const track = (token: string, event: "seen" | "offer") =>
  fetch("/api/webinars/track", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, event }), keepalive: true }).catch(() => {});

export function Room({ token, room, serverNow }: { token: string; room: WebinarRoom; initialPhase: string; serverNow: number }) {
  const w = room.webinar;
  const skew = useMemo(() => serverNow - Date.now(), [serverNow]);
  const [now, setNow] = useState(() => Date.now() + skew);
  const [joined, setJoined] = useState<number | null>(null); // offset (s) at the moment of joining
  const session = new Date(room.session_at);
  const timing = { kind: w.kind, startsAt: null, dailyTimes: [], timezone: w.timezone, durationMinutes: w.duration_minutes, replayHours: w.replay_hours };
  const state = roomState(timing, session, new Date(now));
  const color = w.branding?.primaryColor && /^#[0-9a-f]{6}$/i.test(w.branding.primaryColor) ? w.branding.primaryColor : "#4f46e5";

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + skew), 1000);
    return () => clearInterval(id);
  }, [skew]);
  useEffect(() => {
    if (state.phase !== "live" && state.phase !== "replay") return;
    void track(token, "seen");
    const id = setInterval(() => void track(token, "seen"), 60_000);
    return () => clearInterval(id);
  }, [state.phase, token]);

  const embed = videoEmbed(w.video_url);
  const elapsedMin = (now - session.getTime()) / 60_000;
  const showOffer = w.offer && (state.phase === "replay" || elapsedMin >= w.offer.atMinute);
  const src = (() => {
    if (!embed || embed.kind !== "iframe") return null;
    const u = new URL(embed.src);
    if (joined !== null && w.kind === "evergreen" && embed.provider === "YouTube") {
      u.searchParams.set("start", String(joined));
      u.searchParams.set("autoplay", "1");
    } else if (joined !== null) u.searchParams.set("autoplay", "1");
    return u.toString();
  })();
  const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");

  return (
    <main className="min-h-screen bg-[#0b0b10] text-white">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-5 py-4">
        <p className="font-semibold">{w.business_name}</p>
        {state.phase === "live" ? <span className="rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-bold">LIVE</span> : null}
      </header>
      <div className="mx-auto max-w-5xl px-5 pb-10">
        <h1 className="mb-4 text-2xl font-bold">{w.title}</h1>
        <div className="relative aspect-video overflow-hidden rounded-2xl bg-black ring-1 ring-white/10">
          {state.phase === "waiting" ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
              <p className="text-white/70">Hi {room.first_name || "there"}, we start in</p>
              <p className="font-mono text-5xl font-bold tabular-nums">
                {state.startsInMs >= 86_400_000 ? `${Math.floor(state.startsInMs / 86_400_000)}d ` : ""}{pad((state.startsInMs / 3_600_000) % 24)}:{pad((state.startsInMs / 60_000) % 60)}:{pad((state.startsInMs / 1000) % 60)}
              </p>
              <p className="text-sm text-white/50">Keep this page open. It starts by itself.</p>
            </div>
          ) : state.phase === "ended" ? (
            <div className="flex h-full items-center justify-center text-white/70">This session has ended.</div>
          ) : joined === null ? (
            <button type="button" onClick={() => setJoined(state.phase === "live" ? state.offsetSeconds : 0)} className="flex h-full w-full flex-col items-center justify-center gap-3">
              <span className="flex size-20 items-center justify-center rounded-full" style={{ backgroundColor: color }}><Play className="ml-1 size-9" /></span>
              <span className="font-semibold">{state.phase === "live" ? "Join now" : "Watch the replay"}</span>
            </button>
          ) : src ? (
            <iframe src={src} title={w.title} className="h-full w-full" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
          ) : embed?.kind === "video" ? (
            <video src={embed.src} autoPlay controls className="h-full w-full" onLoadedMetadata={(e) => { if (w.kind === "evergreen" && joined) e.currentTarget.currentTime = joined; }} />
          ) : (
            <div className="flex h-full items-center justify-center">{w.video_url ? <a href={w.video_url} target="_blank" rel="noopener noreferrer" className="underline">Open the session</a> : "The session link isn't set yet."}</div>
          )}
        </div>
        {showOffer ? (
          <div className="mt-6 flex flex-col items-center gap-3 rounded-2xl p-6 text-center" style={{ backgroundColor: `${color}22` }}>
            <p className="text-lg font-semibold">Ready for the next step?</p>
            <a href={w.offer!.url} target="_blank" rel="noopener noreferrer" onClick={() => void track(token, "offer")} className="rounded-xl px-6 py-3 text-lg font-bold text-white shadow-lg" style={{ backgroundColor: color }}>
              {w.offer!.label}
            </a>
          </div>
        ) : null}
        {w.description ? <p className="mt-6 whitespace-pre-line text-white/70">{w.description}</p> : null}
      </div>
    </main>
  );
}
