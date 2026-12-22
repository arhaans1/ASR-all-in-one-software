"use client";

import { isGoogleDriveLink, NO_DRIVE_VIDEO } from "@asr/core/course-video";
import { AlertTriangle } from "lucide-react";
import { cn } from "@/components/ui";

/** What a paid VSL or webinar video field takes (docs/FUNNELS.md "Videos for VSLs and webinars"). */
export const VSL_VIDEO_SOURCES = "A video from the Library (Add from Library; MP4, MOV or WebM, up to 20 GB; it plays exactly as uploaded), or a YouTube (unlisted) or Vimeo link.";

/**
 * Under a paid VSL or webinar video field: a Google Drive link is flagged. A new one can't be saved; one saved before
 * still plays until it's replaced.
 */
export function VslVideoHint({ url, saved, className }: { url: string; saved?: string | null; className?: string }) {
  if (!isGoogleDriveLink(url)) return null;
  const kept = saved != null && saved.trim() === url.trim();
  return (
    <p role="alert" data-drive-video className={cn("mt-1 flex gap-1.5 text-xs text-ink", className)}>
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
      <span>
        {NO_DRIVE_VIDEO}
        {kept ? " This Drive video still plays for now; replace it soon." : ""}
      </span>
    </p>
  );
}
