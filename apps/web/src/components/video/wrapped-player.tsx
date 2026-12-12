"use client";

import { liveVideoStep, videoEmbed, youtubeId } from "@asr/core/course-video";
import { AlertTriangle, Maximize, Minimize, Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";

/**
 * Our own video player around YouTube (unlisted links work), so viewers stay on the page:
 * - YouTube's controls, keyboard shortcuts and annotations are off; we draw our own controls.
 * - A transparent layer covers the video, so the logo, title and "Watch on YouTube" can't be clicked.
 * - The frame is cropped so YouTube's title bar and corner logo fall outside the visible area.
 * - Before playing and when paused, our cover shows (hiding YouTube's "More videos" pause screen).
 * - Playback stops just before the end and shows our end screen (no end-screen suggestions).
 * mode "free": play/pause, seek, speed (course lessons). mode "live": no pause or seeking; the video
 * stays at `liveOffset()` seconds (evergreen webinars that should feel live). mode "locked" (paid VSL): play/pause only,
 * starting at `startAt`; no seek bar, no speed, jumps ahead are undone, and it pauses when the tab is hidden or the
 * window loses focus.
 * Other links: video files and public Google Drive videos play in the browser's own player (a Drive file that won't
 * stream switches to Drive's player, except in "live" mode: see LiveFilePlayer); Vimeo, Loom and Bunny use their own
 * players.
 */
export type PlayerMode = "free" | "live" | "locked";

type YTPlayer = {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(s: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  mute(): void;
  unMute(): void;
  setVolume(v: number): void;
  setPlaybackRate(r: number): void;
  getPlayerState(): number;
  destroy(): void;
};
declare global {
  interface Window {
    YT?: { Player: new (el: HTMLElement, opts: object) => YTPlayer; PlayerState: Record<string, number> };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<void> | null = null;
function loadYouTubeApi(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (!apiPromise) {
    apiPromise = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prev?.();
        resolve();
      };
      const s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      s.async = true;
      document.head.appendChild(s);
    });
  }
  return apiPromise;
}

const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(sec).padStart(2, "0")}`;
};

/** Seconds before the end at which we stop, so YouTube's end screen never shows. */
const END_GUARD = 0.6;
/** How far a "live" video may drift before we put it back in step. */
const LIVE_DRIFT = 3;

export function WrappedPlayer({
  url,
  mode = "free",
  liveOffset,
  title,
  poster,
  startLabel,
  startAt,
  onProgress,
  onEnded,
  onStart,
  onPlayingChange,
  isStream,
  className,
}: {
  url: string;
  /** A live stream (YouTube Live): no end guard, it keeps growing. */
  isStream?: boolean;
  mode?: PlayerMode;
  /** "live" mode: where the video should be right now, in seconds. */
  liveOffset?: () => number;
  title?: string;
  poster?: string | null;
  startLabel?: string;
  /** Where playback starts, in seconds: "free", where the viewer left off; "locked", the furthest they reached. */
  startAt?: number;
  /** Called about every 5 s while playing, with the current position and the video's length (seconds). */
  onProgress?: (seconds: number, duration?: number) => void;
  onEnded?: () => void;
  /** Called when the viewer presses play the first time (joins). */
  onStart?: () => void;
  /** Called when the video starts or stops playing (watch-time tracking). */
  onPlayingChange?: (playing: boolean) => void;
  className?: string;
}) {
  const id = youtubeId(url);
  if (!id && mode === "live") {
    const embed = videoEmbed(url);
    if (embed?.kind === "video")
      return <LiveFilePlayer src={embed.src} liveOffset={liveOffset} title={title} poster={poster} startLabel={startLabel} onStart={onStart} onProgress={onProgress} onEnded={onEnded} onPlayingChange={onPlayingChange} className={className} />;
  }
  if (!id) return <FallbackPlayer url={url} mode={mode} title={title} startAt={startAt} onStart={onStart} onProgress={onProgress} onEnded={onEnded} onPlayingChange={onPlayingChange} className={className} />;
  return <YouTubeWrapped id={id} mode={mode} liveOffset={liveOffset} title={title} poster={poster} startLabel={startLabel} startAt={startAt} onProgress={onProgress} onEnded={onEnded} onStart={onStart} onPlayingChange={onPlayingChange} isStream={isStream} className={className} />;
}

function YouTubeWrapped({
  id,
  mode,
  liveOffset,
  title,
  poster,
  startLabel,
  startAt = 0,
  onProgress,
  onEnded,
  onStart,
  onPlayingChange,
  isStream,
  className,
}: {
  id: string;
  isStream?: boolean;
  mode: PlayerMode;
  liveOffset?: () => number;
  title?: string;
  poster?: string | null;
  startLabel?: string;
  startAt?: number;
  onProgress?: (s: number, duration?: number) => void;
  onEnded?: () => void;
  onStart?: () => void;
  onPlayingChange?: (playing: boolean) => void;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const playingCb = useRef(onPlayingChange);
  playingCb.current = onPlayingChange;
  const mount = useRef<HTMLDivElement>(null);
  const player = useRef<YTPlayer | null>(null);
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(100);
  const [rate, setRate] = useState(1);
  const [full, setFull] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const live = mode === "live";
  const locked = mode === "locked";
  const canSeek = !live && !locked;
  const lastProgress = useRef(0);
  /** "locked": the furthest point reached; anything further is a skip and is undone. */
  const furthest = useRef(Math.max(0, startAt));
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadYouTubeApi().then(() => {
      if (cancelled || !mount.current || !window.YT) return;
      player.current = new window.YT.Player(mount.current, {
        videoId: id,
        host: "https://www.youtube-nocookie.com",
        width: "100%",
        height: "100%",
        playerVars: { controls: 0, disablekb: 1, fs: 0, rel: 0, iv_load_policy: 3, modestbranding: 1, playsinline: 1, cc_load_policy: 0, autoplay: 0, origin: window.location.origin },
        events: {
          onReady: () => {
            if (cancelled) return;
            setReady(true);
            setDuration(player.current?.getDuration() ?? 0);
          },
          onStateChange: (e: { data: number }) => {
            // 1 playing, 2 paused, 0 ended, 3 buffering
            if (e.data === 1) {
              setPlaying(true);
              playingCb.current?.(true);
              setDuration(player.current?.getDuration() ?? 0);
            } else if (e.data === 2) {
              setPlaying(false);
              playingCb.current?.(false);
            } else if (e.data === 0) {
              setPlaying(false);
              playingCb.current?.(false);
              setEnded(true);
              onEnded?.();
            }
          },
        },
      });
    });
    return () => {
      cancelled = true;
      player.current?.destroy();
      player.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Track time; stop before the end; keep "live" videos in step.
  useEffect(() => {
    if (!ready) return;
    const tick = setInterval(() => {
      const p = player.current;
      if (!p) return;
      const t = p.getCurrentTime();
      const d = p.getDuration();
      if (locked && started) {
        if (t > furthest.current + 3) {
          p.seekTo(furthest.current, true);
          return;
        }
        furthest.current = Math.max(furthest.current, t);
      }
      setTime(t);
      if (!isStream && d > 0 && t >= d - END_GUARD && !ended && started) {
        p.pauseVideo();
        setPlaying(false);
        setEnded(true);
        onEnded?.();
      }
      if (playing && onProgress && Date.now() - lastProgress.current > 5000) {
        lastProgress.current = Date.now();
        onProgress(t, d > 0 ? d : undefined);
      }
      if (live && started && liveOffset) {
        const want = liveOffset();
        if (d > 0 && want >= d - END_GUARD) {
          if (!ended) {
            p.pauseVideo();
            setEnded(true);
            onEnded?.();
          }
        } else if (Math.abs(t - want) > LIVE_DRIFT) p.seekTo(Math.max(0, want), true);
        if (!playing && !ended && p.getPlayerState() === 2) p.playVideo(); // no pausing in live mode
      }
    }, 250);
    return () => clearInterval(tick);
  }, [ready, playing, started, ended, live, locked, liveOffset, onEnded, onProgress, isStream]);

  // "locked": pause when the viewer switches tab, minimises or leaves the window.
  useEffect(() => {
    if (!locked) return;
    const pause = () => player.current?.pauseVideo();
    const onVis = () => document.visibilityState === "hidden" && pause();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", pause);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", pause);
    };
  }, [locked]);

  useEffect(() => {
    const onFs = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const start = useCallback(() => {
    const p = player.current;
    if (!p) return;
    if (live && liveOffset) p.seekTo(Math.max(0, liveOffset()), true);
    else if (locked && !started && furthest.current > 1) p.seekTo(furthest.current, true);
    else if (!started && startAt && startAt > 0) p.seekTo(startAt, true);
    setEnded(false);
    p.unMute();
    p.playVideo();
    setStarted(true);
    onStart?.();
  }, [live, locked, liveOffset, onStart, started, startAt]);

  const toggle = () => {
    const p = player.current;
    if (!p) return;
    if (!started || ended) return start();
    if (live) return; // no pausing a live session
    if (playing) p.pauseVideo();
    else p.playVideo();
  };

  const seek = (s: number) => {
    if (!canSeek || !player.current) return;
    player.current.seekTo(s, true);
    setTime(s);
    setEnded(false);
  };

  const replay = () => {
    if (live) return;
    furthest.current = 0;
    player.current?.seekTo(0, true);
    setEnded(false);
    player.current?.playVideo();
  };

  const wake = () => {
    setShowControls(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setShowControls(false), 2500);
  };

  const cover = poster ?? `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  const showCover = !started || (!playing && !live) || ended;

  return (
    <div
      ref={box}
      className={cn("group relative aspect-video w-full overflow-hidden bg-black select-none", full && "aspect-auto h-full", className)}
      onMouseMove={wake}
      onTouchStart={wake}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* The YouTube frame, made taller than the box so its title bar and logo are cropped away. */}
      <div className="pointer-events-none absolute inset-x-0 -top-[60px] -bottom-[60px]" aria-hidden>
        <div ref={mount} className="h-full w-full" />
      </div>

      {/* Click shield: nothing on the YouTube frame can be clicked or hovered. */}
      <button type="button" aria-label={playing ? "Pause" : "Play"} className="absolute inset-0 z-10 cursor-pointer" onClick={toggle} onDoubleClick={() => void toggleFull(box.current)} />

      {showCover ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black bg-cover bg-center" style={{ backgroundImage: ended ? undefined : `url(${JSON.stringify(cover)})` }}>
          <div className="absolute inset-0 bg-black/45" />
          {ended ? (
            <div className="relative text-center">
              <p className="text-lg font-semibold text-white">{live ? "This session has ended" : "Thanks for watching"}</p>
              {!live ? (
                <button type="button" onClick={replay} className="mt-3 inline-flex items-center gap-2 rounded-full bg-white/15 px-4 py-2 text-sm font-medium text-white hover:bg-white/25">
                  <RotateCcw className="size-4" /> Watch again
                </button>
              ) : null}
            </div>
          ) : (
            <button type="button" onClick={start} disabled={!ready} className="relative flex flex-col items-center gap-3 text-white disabled:opacity-60" aria-label={startLabel ?? "Play"}>
              <span className="flex size-16 items-center justify-center rounded-full bg-white/95 text-black shadow-lg transition group-hover:scale-105 sm:size-20">
                <Play className="ml-1 size-7 fill-current sm:size-8" />
              </span>
              {startLabel || title ? <span className="max-w-md px-4 text-center text-sm font-medium drop-shadow">{startLabel ?? title}</span> : null}
            </button>
          )}
        </div>
      ) : null}

      {/* Our controls */}
      {started && !ended ? (
        <div className={cn("absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/80 to-transparent px-3 pt-8 pb-2 text-white transition-opacity", showControls || !playing ? "opacity-100" : "opacity-0")}>
          {canSeek ? (
            <input
              type="range"
              min={0}
              max={Math.max(1, duration - END_GUARD)}
              step={0.5}
              value={Math.min(time, duration)}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label="Seek"
              className="mb-1 h-1 w-full cursor-pointer accent-white"
            />
          ) : null}
          <div className="flex items-center gap-3 text-sm">
            {!live ? (
              <button type="button" onClick={toggle} aria-label={playing ? "Pause" : "Play"} className="rounded p-1 hover:bg-white/15">
                {playing ? <Pause className="size-5 fill-current" /> : <Play className="size-5 fill-current" />}
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded bg-red-600 px-2 py-0.5 text-xs font-bold tracking-wide">
                <span className="size-1.5 animate-pulse rounded-full bg-white" /> LIVE
              </span>
            )}
            <button
              type="button"
              aria-label={muted ? "Unmute" : "Mute"}
              className="rounded p-1 hover:bg-white/15"
              onClick={() => {
                if (muted) player.current?.unMute();
                else player.current?.mute();
                setMuted(!muted);
              }}
            >
              {muted || volume === 0 ? <VolumeX className="size-5" /> : <Volume2 className="size-5" />}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              value={muted ? 0 : volume}
              aria-label="Volume"
              className="hidden h-1 w-20 cursor-pointer accent-white sm:block"
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                player.current?.setVolume(v);
                if (v > 0 && muted) {
                  player.current?.unMute();
                  setMuted(false);
                }
              }}
            />
            {!live ? <span className="tabular-nums text-white/85">{fmt(time)} / {fmt(Math.max(0, duration - END_GUARD))}</span> : <span className="tabular-nums text-white/85">{fmt(time)}</span>}
            <span className="flex-1" />
            {canSeek ? (
              <select
                value={rate}
                aria-label="Speed"
                onChange={(e) => {
                  const r = Number(e.target.value);
                  setRate(r);
                  player.current?.setPlaybackRate(r);
                }}
                className="rounded bg-transparent px-1 py-0.5 text-sm text-white hover:bg-white/15 [&>option]:text-black"
              >
                {[0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => (
                  <option key={r} value={r}>
                    {r}×
                  </option>
                ))}
              </select>
            ) : null}
            <button type="button" aria-label={full ? "Exit full screen" : "Full screen"} onClick={() => void toggleFull(box.current)} className="rounded p-1 hover:bg-white/15">
              {full ? <Minimize className="size-5" /> : <Maximize className="size-5" />}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

async function toggleFull(el: HTMLElement | null) {
  if (!el) return;
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  else await el.requestFullscreen?.().catch(() => {});
}

/** Non-YouTube links: the provider's own player (or a plain video file; "live" files use LiveFilePlayer). */
function FallbackPlayer({
  url,
  mode,
  title,
  startAt,
  onStart,
  onProgress,
  onEnded,
  onPlayingChange,
  className,
}: {
  url: string;
  mode: PlayerMode;
  title?: string;
  startAt?: number;
  onStart?: () => void;
  onProgress?: (s: number, duration?: number) => void;
  onEnded?: () => void;
  onPlayingChange?: (playing: boolean) => void;
  className?: string;
}) {
  const embed = videoEmbed(url);
  const video = useRef<HTMLVideoElement>(null);
  const lastProgress = useRef(0);
  // A Google Drive file that won't stream (not public, or Google's download limit): Drive's own player instead.
  const [failed, setFailed] = useState(false);
  // Other providers' players can't tell us when they start; count the viewer as joined (and watching) on arrival.
  useEffect(() => {
    if (embed?.kind !== "video") {
      onStart?.();
      onPlayingChange?.(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!embed) return <div className={cn("flex aspect-video items-center justify-center bg-black text-sm text-white/60", className)}>Video not available</div>;
  if (embed.kind === "video" && failed && embed.fallback)
    return <iframe src={embed.fallback} title={title ?? "Video"} className={cn("aspect-video w-full bg-black", className)} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />;
  if (embed.kind === "video")
    return (
      <video
        ref={video}
        src={embed.src}
        preload="metadata"
        onError={() => {
          if (!embed.fallback) return;
          setFailed(true);
          // Drive's player can't tell us when it plays: count the viewer as joined and watching, as for other embeds.
          onStart?.();
          onPlayingChange?.(true);
        }}
        onPlay={() => {
          onStart?.();
          onPlayingChange?.(true);
        }}
        onPause={() => onPlayingChange?.(false)}
        onLoadedMetadata={(e) => {
          if (mode !== "live" && startAt && startAt > 0 && e.currentTarget.currentTime < 1) e.currentTarget.currentTime = startAt;
        }}
        onEnded={() => {
          onPlayingChange?.(false);
          onEnded?.();
        }}
        onTimeUpdate={(e) => {
          if (!onProgress || Date.now() - lastProgress.current < 5000) return;
          lastProgress.current = Date.now();
          const d = e.currentTarget.duration;
          onProgress(e.currentTarget.currentTime, Number.isFinite(d) && d > 0 ? d : undefined);
        }}
        controls
        controlsList="nodownload"
        playsInline
        className={cn("aspect-video w-full bg-black", className)}
        onContextMenu={(e) => e.preventDefault()}
      />
    );
  if (embed.kind === "iframe") return <iframe src={embed.src} title={title ?? "Video"} className={cn("aspect-video w-full bg-black", className)} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />;
  return (
    <a href={embed.href} target="_blank" rel="noreferrer" className={cn("flex aspect-video items-center justify-center bg-black text-sm text-white underline", className)}>
      Open the video
    </a>
  );
}

/**
 * "live" mode with a video file or a public Google Drive video (evergreen webinars that should feel live): the browser
 * plays the file with only our controls (join, mute, full screen), kept at `liveOffset()` seconds like the YouTube
 * player; no pausing, seeking or speed. Drive's own player can't be kept at the session's time or stopped from seeking
 * (it starts at 0:00 with a full seek bar), so a file that won't play shows a message and "Try again" (back at the
 * session's time) instead of switching to it.
 */
function LiveFilePlayer({
  src,
  liveOffset,
  title,
  poster,
  startLabel,
  onStart,
  onProgress,
  onEnded,
  onPlayingChange,
  className,
}: {
  src: string;
  liveOffset?: () => number;
  title?: string;
  poster?: string | null;
  startLabel?: string;
  onStart?: () => void;
  onProgress?: (s: number, duration?: number) => void;
  onEnded?: () => void;
  onPlayingChange?: (playing: boolean) => void;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [muted, setMuted] = useState(false);
  const [full, setFull] = useState(false);
  const [time, setTime] = useState(0);
  const lastProgress = useRef(0);
  const cbs = useRef({ onEnded, onPlayingChange });
  cbs.current = { onEnded, onPlayingChange };

  const finish = useCallback(() => {
    video.current?.pause();
    setEnded(true);
    setPlaying(false);
    cbs.current.onPlayingChange?.(false);
    cbs.current.onEnded?.();
  }, []);

  /** Puts the video where the session is; false when the session is already past its end. */
  const toLive = useCallback(() => {
    const v = video.current;
    if (!v || !liveOffset) return true;
    const step = liveVideoStep({ time: v.currentTime, want: liveOffset(), duration: v.duration, paused: false }, 0.5, END_GUARD);
    if (step.end) return false;
    if (step.seekTo !== null) v.currentTime = step.seekTo;
    return true;
  }, [liveOffset]);

  // Keep it at the session's time, and playing (a live session can't be paused).
  useEffect(() => {
    if (!started || ended || failed) return;
    const tick = setInterval(() => {
      const v = video.current;
      if (!v) return;
      setTime(v.currentTime);
      const step = liveVideoStep({ time: v.currentTime, want: liveOffset ? liveOffset() : null, duration: v.duration, paused: v.paused }, LIVE_DRIFT, END_GUARD);
      if (step.end) return finish();
      if (step.seekTo !== null) v.currentTime = step.seekTo;
      if (step.play && !v.ended) void v.play().catch(() => undefined);
    }, 1000);
    return () => clearInterval(tick);
  }, [started, ended, failed, liveOffset, finish]);

  useEffect(() => {
    const onFs = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  // Join, or try again after the file failed to load: both are a click, so the browser lets it play with sound.
  const start = () => {
    const v = video.current;
    if (!v) return;
    if (failed) {
      setFailed(false);
      v.load();
    }
    if (!toLive()) return finish();
    v.muted = muted;
    v.play().catch((e: unknown) => {
      // The browser wants another click (autoplay rules): show the join button again.
      if (e instanceof DOMException && e.name === "NotAllowedError") setStarted(false);
    });
    if (!started) onStart?.();
    setStarted(true);
  };

  const showStart = !started && !ended && !failed;
  return (
    <div
      ref={box}
      className={cn("group relative aspect-video w-full overflow-hidden bg-black select-none", full && "aspect-auto h-full", className)}
      onContextMenu={(e) => e.preventDefault()}
      onDoubleClick={() => started && void toggleFull(box.current)}
    >
      <video
        ref={video}
        src={src}
        title={title}
        preload="metadata"
        playsInline
        disablePictureInPicture
        controlsList="nodownload noplaybackrate"
        className="pointer-events-none absolute inset-0 size-full"
        onLoadedMetadata={() => {
          if (started && !toLive()) finish();
        }}
        onPlay={() => {
          setPlaying(true);
          onPlayingChange?.(true);
        }}
        onPause={() => {
          setPlaying(false);
          onPlayingChange?.(false);
        }}
        onRateChange={(e) => {
          if (e.currentTarget.playbackRate !== 1) e.currentTarget.playbackRate = 1;
        }}
        onTimeUpdate={(e) => {
          if (!onProgress || Date.now() - lastProgress.current < 5000) return;
          lastProgress.current = Date.now();
          const d = e.currentTarget.duration;
          onProgress(e.currentTarget.currentTime, Number.isFinite(d) && d > 0 ? d : undefined);
        }}
        onEnded={() => {
          if (!ended) finish();
        }}
        onError={() => {
          setFailed(true);
          setPlaying(false);
          onPlayingChange?.(false);
        }}
      />

      {showStart ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-cover bg-center" style={poster ? { backgroundImage: `url(${JSON.stringify(poster)})` } : undefined}>
          <div className="absolute inset-0 bg-black/45" />
          <button type="button" onClick={start} className="relative flex flex-col items-center gap-3 text-white" aria-label={startLabel ?? "Play"}>
            <span className="flex size-16 items-center justify-center rounded-full bg-white/95 text-black shadow-lg transition group-hover:scale-105 sm:size-20">
              <Play className="ml-1 size-7 fill-current sm:size-8" />
            </span>
            {startLabel || title ? <span className="max-w-md px-4 text-center text-sm font-medium drop-shadow">{startLabel ?? title}</span> : null}
          </button>
        </div>
      ) : null}

      {failed && !ended ? (
        <div role="alert" className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center text-white">
          <AlertTriangle className="size-7 text-amber-300" aria-hidden />
          <p className="font-semibold">The video can&apos;t play right now</p>
          <p className="max-w-sm text-sm text-white/70">Check your connection and try again. You&apos;ll rejoin where the session is now.</p>
          <button type="button" onClick={start} className="mt-1 inline-flex items-center gap-2 rounded-full bg-white/15 px-4 py-2 text-sm font-medium hover:bg-white/25">
            <RotateCcw className="size-4" /> Try again
          </button>
        </div>
      ) : null}

      {ended ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/70">
          <p className="text-lg font-semibold text-white">This session has ended</p>
        </div>
      ) : null}

      {started && !ended && !failed ? (
        <div className="absolute inset-x-0 bottom-0 z-30 flex items-center gap-3 bg-gradient-to-t from-black/80 to-transparent px-3 pt-8 pb-2 text-sm text-white">
          <span className="inline-flex items-center gap-1.5 rounded bg-red-600 px-2 py-0.5 text-xs font-bold tracking-wide">
            <span className="size-1.5 animate-pulse rounded-full bg-white" /> LIVE
          </span>
          <button
            type="button"
            aria-label={muted ? "Unmute" : "Mute"}
            className="rounded p-1 hover:bg-white/15"
            onClick={() => {
              const next = !muted;
              if (video.current) video.current.muted = next;
              setMuted(next);
            }}
          >
            {muted ? <VolumeX className="size-5" /> : <Volume2 className="size-5" />}
          </button>
          <span className="tabular-nums text-white/85">{fmt(time)}</span>
          {!playing ? <span className="text-xs text-white/70">Loading…</span> : null}
          <span className="flex-1" />
          <button type="button" aria-label={full ? "Exit full screen" : "Full screen"} onClick={() => void toggleFull(box.current)} className="rounded p-1 hover:bg-white/15">
            {full ? <Minimize className="size-5" /> : <Maximize className="size-5" />}
          </button>
        </div>
      ) : null}
    </div>
  );
}
