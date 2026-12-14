"use client";

import { useState } from "react";

/**
 * A video file in the browser's own player. With `fallback` (a Google Drive file's own player), a file that won't play
 * (not shared publicly, or Google's download limit for busy files) switches to that player instead of a black box.
 */
export function FileVideo({ src, fallback, title, className, poster }: { src: string; fallback?: string; title?: string; className?: string; poster?: string | null }) {
  const [failed, setFailed] = useState(false);
  if (failed && fallback) return <iframe src={fallback} title={title ?? "Video"} className={className} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />;
  return <video src={src} title={title} poster={poster ?? undefined} controls controlsList="nodownload" playsInline preload="metadata" className={className} onError={() => fallback && setFailed(true)} onContextMenu={(e) => e.preventDefault()} />;
}
