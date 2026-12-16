"use client";

import { videoEmbed } from "@asr/core/course-video";
import { FileVideo } from "@/components/video/file-video";
import { countdownRedirect, evergreenMinutes, safeHref, timeLeft } from "@asr/core/page-links";
import { PlayCircle } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../ui/cn";

// The page's pop-ups (docs/FUNNELS.md "Pop-ups") live in page-popups.tsx.
export { PopupContext, PopupProvider, usePopup } from "./page-popups";

/**
 * A video (unlisted YouTube works) in a clean frame. The optional button appears once the video
 * has played N seconds (YouTube reports its time to the page), or after N seconds on the page for
 * other players.
 */
/**
 * The border and glow around a section's player (docs/FUNNELS.md "Video border and glow"), with the player's own corner
 * radius. Nothing extra when both are off.
 */
export function VideoFrame({ shadow, radius, children }: { shadow: string | null; radius: string; children: ReactNode }) {
  if (!shadow) return <>{children}</>;
  return (
    <div className="asr-vid-frame" style={{ boxShadow: shadow, borderRadius: radius }}>
      {children}
    </div>
  );
}

export function VideoBlock({ url, editing, delay, frame = null, children }: { url: string; editing: boolean; delay: number; frame?: string | null; children: (visible: boolean) => ReactNode }) {
  const embed = videoEmbed(url);
  const playerRef = useRef<HTMLIFrameElement>(null);
  const wait = Math.max(0, Math.min(36_000, Math.floor(delay) || 0));
  const [shown, setShown] = useState(wait === 0);
  const youtube = embed?.kind === "iframe" && embed.provider === "YouTube";

  useEffect(() => {
    if (editing || shown || !embed) return;
    if (!youtube) {
      const t = setTimeout(() => setShown(true), wait * 1000);
      return () => clearTimeout(t);
    }
    // YouTube's player posts its current time once we say we're listening.
    const listen = () => playerRef.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: "asr-video" }), "*");
    const onMessage = (e: MessageEvent) => {
      if (e.source !== playerRef.current?.contentWindow || typeof e.data !== "string") return;
      try {
        const d = JSON.parse(e.data) as { event?: string; info?: { currentTime?: number } };
        if (d.event === "infoDelivery" && (d.info?.currentTime ?? 0) >= wait) setShown(true);
      } catch {
        /* not the player's message */
      }
    };
    window.addEventListener("message", onMessage);
    const el = playerRef.current;
    el?.addEventListener("load", listen);
    const again = setInterval(listen, 3000); // in case the first one was too early
    return () => {
      window.removeEventListener("message", onMessage);
      el?.removeEventListener("load", listen);
      clearInterval(again);
    };
  }, [editing, shown, embed, youtube, wait]);

  let player: ReactNode;
  if (!embed) {
    player = editing ? (
      <div className="flex aspect-video w-full items-center justify-center rounded-2xl border-2 border-dashed border-current/20 bg-current/5 text-sm opacity-60">
        <PlayCircle className="mr-2 size-5" /> Add a YouTube (unlisted is fine), Vimeo, Loom or Google Drive link in section settings
      </div>
    ) : null;
  } else if (embed.kind === "iframe") {
    const src = youtube ? `${embed.src}&modestbranding=1&playsinline=1&enablejsapi=1` : embed.src;
    player = (
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-black shadow-xl ring-1 ring-current/10">
        <iframe
          ref={playerRef}
          src={src}
          title="Video"
          className={cn("absolute inset-0 size-full", editing && "pointer-events-none")}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>
    );
  } else if (embed.kind === "video") {
    player = <FileVideo src={embed.src} fallback={embed.fallback} className="aspect-video w-full rounded-2xl bg-black shadow-xl" />;
  } else {
    player = (
      <a href={safeHref(embed.href) ?? "#"} target="_blank" rel="noopener noreferrer" className="flex aspect-video w-full items-center justify-center rounded-2xl bg-black text-white">
        <PlayCircle className="mr-2 size-6" /> Watch the video
      </a>
    );
  }
  return (
    <>
      {player ? (
        <VideoFrame shadow={frame} radius="1rem">
          {player}
        </VideoFrame>
      ) : null}
      {children(shown || editing)}
    </>
  );
}

/**
 * The time a countdown counts to, and the clock (null until the browser takes over: rendered on the server without
 * seconds ticking). An evergreen countdown ("evergreen:90") ends that long after the visitor's first visit, kept in
 * their browser per page and section; in the editor it starts afresh each time.
 */
function useCountdown(endsAt: string, storageKey: string, editing: boolean): { now: number | null; end: string } {
  const [now, setNow] = useState<number | null>(null);
  const [start, setStart] = useState<number | null>(null);
  const minutes = evergreenMinutes(endsAt);
  useEffect(() => {
    const t0 = Date.now();
    if (minutes !== null) {
      let first = t0;
      if (!editing) {
        const key = `asr_cd_${window.location.pathname}_${storageKey}`;
        try {
          const saved = Number(window.localStorage.getItem(key));
          if (saved > 0 && saved <= t0) first = saved;
          else window.localStorage.setItem(key, String(t0));
        } catch {
          // Storage blocked: the timer starts on each visit.
        }
      }
      setStart(first);
    }
    setNow(t0);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [minutes, editing, storageKey]);
  if (minutes === null) return { now, end: endsAt };
  return { now, end: new Date((start ?? Date.now()) + minutes * 60_000).toISOString() };
}

/** The announcement bar's timer on one line ("2d 04h 12m 09s"); hidden once the time has passed. */
export function InlineCountdown({ endsAt, editing, storageKey }: { endsAt: string; editing: boolean; storageKey: string }) {
  const { now, end } = useCountdown(endsAt, storageKey, editing);
  if (!endsAt.trim()) return null;
  if (endsAt.includes("{{")) return editing ? <span className="text-xs opacity-70">(countdown on the live page)</span> : null;
  const left = timeLeft(end, now ?? Date.parse(end) - 1);
  if (!left || (left.done && now !== null)) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    <span role="timer" aria-live="off" className="rounded-md bg-black/15 px-2 py-0.5 font-mono text-sm font-bold tabular-nums" suppressHydrationWarning data-bar-timer>
      {now === null ? "--" : `${left.days ? `${left.days}d ` : ""}${pad(left.hours)}h ${pad(left.minutes)}m ${pad(left.seconds)}s`}
    </span>
  );
}

/**
 * Counts down to a date-time (or for a set time from the visitor's first visit). When the time is up (docs/FUNNELS.md
 * "Countdown: when time is up") it shows the "time's up" text, tells the section to hide (onExpire "hide"), or sends the
 * visitor to another page (onExpire "redirect"). The editor always shows the text, with a note for the other two.
 */
export function Countdown({
  endsAt,
  expiredText,
  editing,
  storageKey,
  onExpire = "text",
  expireHref,
  onDone,
}: {
  endsAt: string;
  expiredText: string;
  editing: boolean;
  storageKey: string;
  onExpire?: "text" | "hide" | "redirect";
  expireHref?: string;
  onDone?: () => void;
}) {
  const { now, end } = useCountdown(endsAt, storageKey, editing);
  const left = endsAt.includes("{{") ? null : timeLeft(end, now ?? Date.parse(end) - 1);
  const over = !!left?.done && now !== null;
  const target = onExpire === "redirect" ? countdownRedirect(expireHref) : null;
  useEffect(() => {
    if (!over || editing) return;
    if (target) window.location.assign(target);
    else if (onExpire === "hide") onDone?.();
  }, [over, editing, target, onExpire, onDone]);
  if (editing && endsAt.includes("{{")) return <p className="text-sm opacity-60">Counts down to {endsAt.replace(/[{}]/g, "").trim()} (filled in on the live page).</p>;
  if (!left) {
    return editing ? <p className="text-sm opacity-60">Set the end date and time in section settings.</p> : null;
  }
  if (over) {
    if (!editing && (target || onExpire === "hide")) return null;
    return (
      <>
        <p className="text-xl font-semibold">{expiredText}</p>
        {editing && onExpire !== "text" ? (
          <p className="mt-2 text-xs opacity-60">
            {onExpire === "hide" ? "On the live page this section disappears now." : target ? `On the live page visitors go to ${target} now.` : "Add the page to go to in section settings."}
          </p>
        ) : null}
      </>
    );
  }
  const parts: [number, string][] = [
    [left.days, "Days"],
    [left.hours, "Hours"],
    [left.minutes, "Minutes"],
    [left.seconds, "Seconds"],
  ];
  return (
    <div className="flex justify-center gap-3 sm:gap-4" role="timer" aria-live="off">
      {parts.map(([n, label]) => (
        <div key={label} className="w-[4.5rem] rounded-2xl bg-current/[0.05] px-2 py-3 ring-1 ring-current/10 sm:w-24 sm:py-4">
          <p className="text-3xl font-extrabold tabular-nums sm:text-4xl" suppressHydrationWarning>
            {now === null ? "--" : String(n).padStart(2, "0")}
          </p>
          <p className="mt-1 text-[11px] font-medium tracking-wide uppercase opacity-60">{label}</p>
        </div>
      ))}
    </div>
  );
}
