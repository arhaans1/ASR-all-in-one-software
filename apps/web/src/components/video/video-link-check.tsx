"use client";

import type { DriveVideoCheck } from "@asr/core";
import { driveFileId } from "@asr/core/course-video";
import { useEffect, useState } from "react";
import { checkVideoLinkAction } from "@/app/video-actions";
import { cn } from "@/components/ui/cn";
import { formatBytes } from "@/components/ui/format";

/** Above this, a Drive video starts slowly on phones (Drive sends the original file, not smaller versions). */
const BIG = 1024 ** 3;

/**
 * The hint under a video link field: for a Google Drive link, whether it will play in the app's own player (it must be
 * shared as "Anyone with the link"). Other links show nothing.
 */
export function VideoLinkCheck({ url, className }: { url: string; className?: string }) {
  const id = driveFileId(url);
  const [result, setResult] = useState<{ id: string; check: DriveVideoCheck | null } | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    const t = setTimeout(() => {
      void checkVideoLinkAction(url).then((r) => {
        if (live) setResult({ id, check: r.ok ? r.data : { status: "unknown" } });
      });
    }, 500);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // Checked once per file, not on every keystroke elsewhere in the link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  if (!id) return null;
  const check = result?.id === id ? result.check : null;
  let tone: "muted" | "ok" | "warn" | "bad" = "muted";
  let text: string;
  if (!check) text = "Checking the Google Drive video…";
  else if (check.status === "ok") {
    tone = check.mov || (check.size ?? 0) > BIG ? "warn" : "ok";
    text = "Google Drive video: it plays in your own player, without Drive's buttons or links.";
    if (check.mov) text += " It's a .mov file, which Chrome and Android phones may not play: export it as MP4 (H.264) to play everywhere.";
    else if (check.size && check.size > BIG) text += ` It's ${formatBytes(check.size)}, so it may start slowly on phones. Under 500 MB plays best.`;
  } else if (check.status === "private") {
    tone = "bad";
    text = "This Drive file isn't shared publicly, so viewers can't play it. In Google Drive, click Share and set General access to \"Anyone with the link\" (Viewer).";
  } else if (check.status === "not_video") {
    tone = "bad";
    text = "That Google Drive file isn't a video.";
  } else if (check.status === "limited") {
    tone = "warn";
    text = "Google is limiting downloads of this file right now (too many views). Viewers get Drive's own player until it clears, usually within a day.";
  } else if (check.status === "missing") {
    tone = "bad";
    text = "Google Drive can't find this file. Copy the link again from Share → Copy link.";
  } else text = "Couldn't check this Drive link just now. Make sure it's shared as \"Anyone with the link\".";
  return (
    <p role="status" data-testid="video-link-check" className={cn("mt-1.5 text-xs", { muted: "text-muted", ok: "text-success", warn: "text-warning", bad: "text-danger" }[tone], className)}>
      {text}
    </p>
  );
}
