"use client";

import { videoEmbed, youtubeId } from "@asr/core/course-video";
import { VSL_UNLOCK_NOTE, vslUnlockNote } from "@asr/core/vsl-note";
import { Lock, Pause, Play, PlayCircle } from "lucide-react";
import type { PageNode } from "@asr/core/page-tree/types";
import { createElement, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/components/ui/cn";
import { WrappedPlayer } from "@/components/video/wrapped-player";
import { T } from "./editable";
import { VideoFrame } from "./page-extras";

/**
 * The paid VSL watch page's locked video (docs/FUNNELS.md "Paid VSL call booking"). Only people with access (worked
 * out on the server: a paid order's thank-you reference or their own signed watch link) get the player. Play/pause only:
 * no seek bar, no speed, it starts where they left off and pauses when the tab is hidden or the window loses focus.
 * Seconds count only while it plays in view; every 15 s (and on pause / leaving) the page sends them to
 * /api/vsl/watch, which caps them and says when "Book your call" unlocks.
 * `preview`: the owner's signed-in draft preview: the same player, counted in the browser only (nothing is sent or saved).
 */
export type VslWatchClient = {
  pageId: string;
  token: string;
  firstName: string;
  watched: number;
  position: number;
  unlockSeconds: number;
  unlocked: boolean;
  preview?: boolean;
  /**
   * "Book your call" for this buyer: on the client's domain when they're on it, with their contact link (next-step.ts
   * vslBookHref). Only once unlocked: a locked page never has it.
   */
  bookHref?: string | null;
  /** The player's own button HTML for this buyer ({href} filled in, cleaned: vslButtonHtml), only once unlocked. */
  buttonHtml?: string | null;
  /** The page's address (account and slug), so /api/vsl/watch can send the parts hidden until the video unlocks. */
  address?: { s: string; p: string } | null;
};

/**
 * What /api/vsl/watch sends once the video unlocks (docs/FUNNELS.md "Hide until the video unlocks"): the parts hidden
 * until then (with their style sheet, forms and calendars), the buyer's booking link and the player's own button.
 */
export type VslReveal = {
  nodes: PageNode[];
  css: string;
  forms: Record<string, unknown>;
  calendars: Record<string, unknown>;
  reviews: unknown;
  bookHref: string | null;
  buttonHtml: string | null;
};

const BEAT_MS = 15_000;

const mmss = (s: number) => {
  const v = Math.max(0, Math.ceil(s));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}`;
};

export function VslWatchBlock({ url, access, editing, lockedText, unlockNote, button, frame = null, onReveal }: { url: string; access: VslWatchClient | null; editing: boolean; lockedText: string | null; unlockNote?: string | null; button: ReactNode; frame?: string | null; onReveal?: (reveal: VslReveal | null) => void }) {
  if (editing) {
    // The line under the video, edited where it shows (as the heading and button text are): its own words, with {time}
    // for the time left. Cleared, it's the default line again; hidden ("") only from the section's settings.
    const note = unlockNote === "" ? null : unlockNote?.trim() ? unlockNote : VSL_UNLOCK_NOTE;
    return (
      <div className="asr-vsl space-y-6">
        <VideoFrame shadow={frame} radius="1rem">
          <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-current/20 bg-current/5 p-6 text-center text-sm opacity-70">
            <Lock className="size-6" />
            <span>Locked video{url ? "" : ": add the video link in the funnel settings (or this section's settings)"}.</span>
            <span className="max-w-md text-xs">Only buyers can play it, with no seeking or speed change. The button below appears after the minutes set in the funnel settings.</span>
          </div>
        </VideoFrame>
        {note !== null ? <T as="p" value={note} path={["unlockNote"]} optional placeholder="Line under the video: {time} is the time left" className="asr-vsl-countdown text-center text-sm opacity-70" /> : null}
        <div className="asr-vsl-button flex justify-center">{button}</div>
      </div>
    );
  }
  if (!access) {
    return (
      <VideoFrame shadow={frame} radius="var(--card-r,1rem)">
        <div className="asr-vsl asr-vsl-locked flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-[var(--card-r,1rem)] bg-black/90 p-6 text-center text-white">
          <Lock className="size-8 opacity-80" />
          <p className="max-w-md text-base">{lockedText || "This video is for people who registered."}</p>
        </div>
      </VideoFrame>
    );
  }
  return <VslPlayer url={url} access={access} button={button} unlockNote={unlockNote} frame={frame} onReveal={onReveal} />;
}

function VslPlayer({ url, access, button, unlockNote, frame, onReveal }: { url: string; access: VslWatchClient; button: ReactNode; unlockNote?: string | null; frame: string | null; onReveal?: (reveal: VslReveal | null) => void }) {
  const [watched, setWatched] = useState(access.watched);
  const [unlocked, setUnlocked] = useState(access.unlocked);
  const playing = useRef(false);
  const position = useRef(access.position);
  const pending = useRef(0);
  const sending = useRef(false);
  // Unlocked on the server but the hidden parts not here yet: ask for them (again) with the next beat.
  const revealed = useRef(access.unlocked);
  const unlockedRef = useRef(access.unlocked);
  const reveal = useRef(onReveal);
  reveal.current = onReveal;
  const asked = useRef(0);

  const flush = useCallback(
    async (beacon = false) => {
      if (access.preview) return void (pending.current = 0);
      // At most a few tries for the hidden parts (each beat after the unlock), so a page that can't get them stops asking.
      const want = !revealed.current && !!access.address && asked.current < 6;
      if ((pending.current <= 0 && !(want && unlockedRef.current)) || (sending.current && !beacon)) return;
      const body = JSON.stringify({ page: access.pageId, t: access.token, s: pending.current, p: Math.floor(position.current), ...(want && access.address ? { a: access.address.s, g: access.address.p, r: 1 } : {}) });
      pending.current = 0;
      if (want && unlockedRef.current) asked.current += 1;
      if (beacon && typeof navigator.sendBeacon === "function") {
        navigator.sendBeacon("/api/vsl/watch", new Blob([body], { type: "application/json" }));
        return;
      }
      sending.current = true;
      try {
        const res = await fetch("/api/vsl/watch", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true });
        if (res.ok) {
          const d = (await res.json()) as { watched?: number; unlocked?: boolean; reveal?: VslReveal | null };
          if (typeof d.watched === "number") setWatched(d.watched);
          if (!d.unlocked) unlockedRef.current = false;
          else {
            unlockedRef.current = true;
            setUnlocked(true);
            if (d.reveal && !revealed.current) {
              revealed.current = true;
              reveal.current?.(d.reveal);
            }
          }
        }
      } catch {
        /* offline: the seconds are lost, the next beat carries on */
      } finally {
        sending.current = false;
      }
    },
    [access.pageId, access.token, access.preview, access.address?.s, access.address?.p],
  );

  // Count a second only while it plays and the page is in view; beat every 15 s.
  useEffect(() => {
    const tick = setInterval(() => {
      if (!playing.current || document.visibilityState !== "visible") return;
      pending.current += 1;
      setWatched((w) => w + 1);
    }, 1000);
    const beat = setInterval(() => void flush(), BEAT_MS);
    const leave = () => void flush(true);
    window.addEventListener("pagehide", leave);
    return () => {
      clearInterval(tick);
      clearInterval(beat);
      window.removeEventListener("pagehide", leave);
    };
  }, [flush]);

  // Reaching the unlock time: ask the server straight away (it decides, and sends what was hidden until then).
  const due = !unlocked && watched >= access.unlockSeconds;
  useEffect(() => {
    if (!due) return;
    if (access.preview) {
      setUnlocked(true);
      revealed.current = true;
      reveal.current?.(null);
    } else {
      unlockedRef.current = true;
      void flush();
    }
  }, [due, flush, access.preview]);

  const onPlaying = useCallback(
    (p: boolean) => {
      playing.current = p;
      if (!p) void flush();
    },
    [flush],
  );
  const onPosition = useCallback((s: number) => {
    position.current = s;
  }, []);

  const left = access.unlockSeconds - watched;
  const note = vslUnlockNote(unlockNote, mmss(left));
  const yt = youtubeId(url);
  const embed = yt ? null : videoEmbed(url);
  let player: ReactNode;
  if (yt) player = <WrappedPlayer url={url} mode="locked" startAt={access.position} onPlayingChange={onPlaying} onProgress={onPosition} startLabel={access.firstName ? `Welcome, ${access.firstName}! Press play` : "Press play"} className="rounded-[var(--card-r,1rem)] shadow-xl" />;
  else if (embed?.kind === "iframe" && embed.provider === "Vimeo") player = <VimeoLocked src={embed.src} startAt={access.position} onPlaying={onPlaying} onPosition={onPosition} />;
  else if (embed?.kind === "video") player = <FileLocked src={embed.src} fallback={embed.fallback} startAt={access.position} onPlaying={onPlaying} onPosition={onPosition} />;
  else
    player = (
      <div className="flex aspect-video w-full items-center justify-center rounded-[var(--card-r,1rem)] bg-black p-6 text-center text-white/80">
        <PlayCircle className="mr-2 size-6" /> {url ? "This video link can't be locked. Use a YouTube, Vimeo, Google Drive or .mp4 link." : "The video isn't added yet."}
      </div>
    );

  return (
    <div className="asr-vsl space-y-6">
      {access.preview ? <p className="rounded-lg bg-amber-100 px-3 py-2 text-center text-sm text-amber-900">Preview: watch time is counted here only and isn&apos;t saved. Reload to start again.</p> : null}
      <VideoFrame shadow={frame} radius="var(--card-r,1rem)">
        {player}
      </VideoFrame>
      {unlocked ? (
        <div className="asr-vsl-button flex justify-center animate-slide-up">{button}</div>
      ) : note ? (
        <p className="asr-vsl-countdown text-center text-sm opacity-70" aria-live="polite">
          {note}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The player's own button (docs/FUNNELS.md "Your own Book button"): the account's HTML and CSS in a shadow root of its
 * own, so the page's styles can't reach it and its CSS can't reach the page. `html` came from the server once the video
 * unlocked (vslButtonHtml: cleaned, {href} filled in). Links open in this tab; a `data-href` element opens its link on
 * click. When it can't be drawn as a usable link (nothing to click, hidden, an error), the default button shows instead,
 * so a buyer always has a way to book.
 */
export function VslOwnButton({ html, href, fallback }: { html: string | null | undefined; href: string | null | undefined; fallback: ReactNode }) {
  const host = useRef<HTMLElement>(null);
  const [failed, setFailed] = useState(!html?.trim() || !href);
  useEffect(() => {
    if (!html?.trim() || !href) return void setFailed(true);
    const el = host.current;
    if (!el) return;
    let frame = 0;
    try {
      const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
      root.innerHTML = `<style>${VSL_OWN_BUTTON_BASE}</style>${html}`;
      for (const a of root.querySelectorAll("a[target]")) a.removeAttribute("target");
      const targets = [...root.querySelectorAll<HTMLElement>("a[href],[data-href]")].filter((x) => x.getAttribute(x.tagName === "A" ? "href" : "data-href") === href);
      for (const t of targets)
        if (t.tagName !== "A")
          t.addEventListener("click", (e) => {
            e.preventDefault();
            window.location.assign(href);
          });
      // Usable: something that links to the booking page, drawn and visible.
      frame = requestAnimationFrame(() => {
        const ok = targets.some((t) => {
          const r = t.getBoundingClientRect();
          const cs = getComputedStyle(t);
          return r.width >= 1 && r.height >= 1 && cs.visibility !== "hidden" && cs.display !== "none" && cs.pointerEvents !== "none" && Number(cs.opacity || "1") > 0.05;
        });
        if (!ok) setFailed(true);
      });
    } catch {
      setFailed(true);
    }
    return () => cancelAnimationFrame(frame);
  }, [html, href]);
  if (failed) return <>{fallback}</>;
  // A custom element, so the page's own CSS for divs or spans doesn't reach the host either; its inline style resets it.
  return createElement("asr-vsl-button", { ref: host, "data-vsl-own-button": "", style: { all: "initial", display: "block", width: "100%", maxWidth: "100%" } });
}

/** The shadow root's starting styles: nothing inherited from the page, a plain font, centred; the account's CSS comes after. */
export const VSL_OWN_BUTTON_BASE = ':host{all:initial;display:block;width:100%;max-width:100%;overflow:visible;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;line-height:1.5;text-align:center}*,*::before,*::after{box-sizing:border-box}img,svg{max-width:100%;height:auto}';

/** Pause when the tab is hidden or the window loses focus (the video frame can't take focus: it sits under a shield). */
function useAutoPause(pause: () => void) {
  const ref = useRef(pause);
  ref.current = pause;
  useEffect(() => {
    const onVis = () => document.visibilityState === "hidden" && ref.current();
    const onBlur = () => ref.current();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
}

type LockedProps = { src: string; startAt: number; onPlaying: (p: boolean) => void; onPosition: (s: number) => void };

function Shield({ playing, started, onToggle, children }: { playing: boolean; started: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-[var(--card-r,1rem)] bg-black shadow-xl select-none" onContextMenu={(e) => e.preventDefault()}>
      {children}
      <button type="button" aria-label={playing ? "Pause" : "Play"} onClick={onToggle} className="group absolute inset-0 z-10 flex cursor-pointer items-center justify-center">
        {!playing ? (
          <span className="flex size-16 items-center justify-center rounded-full bg-white/95 text-black shadow-lg transition group-hover:scale-105 sm:size-20">
            <Play className="ml-1 size-7 fill-current sm:size-8" />
          </span>
        ) : (
          <span className="absolute bottom-3 left-3 rounded-full bg-black/50 p-2 text-white opacity-0 transition group-hover:opacity-100">
            <Pause className="size-5 fill-current" />
          </span>
        )}
      </button>
      {!started ? <span className="pointer-events-none absolute inset-0 bg-black/30" /> : null}
    </div>
  );
}

/**
 * Vimeo through its player's postMessage API (no script to load): controls, keyboard and the title bar are off where
 * the owner's plan allows, and a shield covers the frame either way, so only our play/pause works. Skips are undone.
 */
function VimeoLocked({ src, startAt, onPlaying, onPosition }: LockedProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const furthest = useRef(Math.max(0, startAt));
  const seeked = useRef(false);
  const send = useCallback((method: string, value?: unknown) => frame.current?.contentWindow?.postMessage(JSON.stringify(value === undefined ? { method } : { method, value }), "https://player.vimeo.com"), []);
  const u = new URL(src);
  for (const [k, v] of Object.entries({ controls: "0", keyboard: "0", title: "0", byline: "0", portrait: "0", pip: "0", dnt: "1", playsinline: "1" })) u.searchParams.set(k, v);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== "https://player.vimeo.com") return;
      let d: { event?: string; data?: { seconds?: number } };
      try {
        d = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
      } catch {
        return;
      }
      if (d.event === "ready") for (const ev of ["play", "pause", "ended", "timeupdate"]) send("addEventListener", ev);
      else if (d.event === "play") (setPlaying(true), onPlaying(true));
      else if (d.event === "pause" || d.event === "ended") (setPlaying(false), onPlaying(false));
      else if (d.event === "timeupdate" && typeof d.data?.seconds === "number") {
        const t = d.data.seconds;
        if (t > furthest.current + 3) return void send("setCurrentTime", furthest.current);
        furthest.current = Math.max(furthest.current, t);
        onPosition(t);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [send, onPlaying, onPosition]);

  useAutoPause(() => send("pause"));
  const toggle = () => {
    if (!seeked.current && furthest.current > 1) send("setCurrentTime", furthest.current);
    seeked.current = true;
    setStarted(true);
    send(playing ? "pause" : "play");
  };
  return (
    <Shield playing={playing} started={started} onToggle={toggle}>
      <iframe ref={frame} src={u.toString()} title="Video" className="pointer-events-none absolute inset-0 size-full" allow="autoplay; fullscreen" tabIndex={-1} />
    </Shield>
  );
}

/**
 * A plain video file (.mp4 / .webm, or a public Google Drive video) without the browser's controls. A Drive file that
 * won't stream (not public, or Google's download limit for busy files) switches to Drive's own player, which can't be
 * locked: time on the page then counts as watched, as for other players that don't report their time.
 */
function FileLocked({ src, fallback, startAt, onPlaying, onPosition }: LockedProps & { fallback?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const furthest = useRef(Math.max(0, startAt));
  useAutoPause(() => video.current?.pause());
  if (failed && fallback)
    return (
      <div className="relative aspect-video w-full overflow-hidden rounded-[var(--card-r,1rem)] bg-black shadow-xl">
        <iframe src={fallback} title="Video" className="absolute inset-0 size-full" allow="autoplay; encrypted-media; fullscreen" allowFullScreen />
      </div>
    );
  const toggle = () => {
    const v = video.current;
    if (!v) return;
    if (!started && furthest.current > 1) v.currentTime = furthest.current;
    setStarted(true);
    if (v.paused) void v.play().catch(() => {});
    else v.pause();
  };
  return (
    <Shield playing={playing} started={started} onToggle={toggle}>
      <video
        ref={video}
        src={src}
        playsInline
        preload="metadata"
        disablePictureInPicture
        controlsList="nodownload noplaybackrate"
        className={cn("pointer-events-none absolute inset-0 size-full")}
        onError={() => {
          if (!fallback) return;
          setFailed(true);
          onPlaying(true);
        }}
        onPlay={() => (setPlaying(true), onPlaying(true))}
        onPause={() => (setPlaying(false), onPlaying(false))}
        onRateChange={(e) => {
          if (e.currentTarget.playbackRate !== 1) e.currentTarget.playbackRate = 1;
        }}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          if (t > furthest.current + 3) e.currentTarget.currentTime = furthest.current;
          else {
            furthest.current = Math.max(furthest.current, t);
            onPosition(t);
          }
        }}
      />
    </Shield>
  );
}
