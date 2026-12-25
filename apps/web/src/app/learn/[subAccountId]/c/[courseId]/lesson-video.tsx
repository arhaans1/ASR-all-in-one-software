"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { WrappedPlayer } from "@/components/video/wrapped-player";
import { saveVideoPositionAction } from "../../actions";

/** Sent on the page when a lesson's video plays to the end (detail: the lesson id). */
const VIDEO_ENDED = "asr:lesson-video-ended";

/**
 * The lesson's video (docs/COURSES.md "Completing with the video"). When it plays to the end it tells the page (for
 * "Watch to the end, then mark complete") and, with `complete` (the "Complete when the video ends" setting), marks the
 * lesson complete.
 */
export function LessonVideo({
  subAccountId,
  url,
  title,
  lessonId,
  resumeAt,
  complete,
}: {
  subAccountId: string;
  url: string;
  title: string;
  lessonId: string;
  /** Where the video picks up (docs/COURSES.md "Picking up where they left off"). */
  resumeAt?: number;
  complete?: () => Promise<void>;
}) {
  const router = useRouter();
  const sent = useRef(false);
  const saved = useRef(resumeAt ?? 0);
  const length = useRef<number | null>(null);
  // Where they are, saved every 15 seconds of watching (or skipping).
  const progress = (t: number, d?: number) => {
    if (d) length.current = d;
    if (Math.abs(t - saved.current) < 15) return;
    saved.current = t;
    void saveVideoPositionAction(subAccountId, lessonId, Math.floor(t), d ? Math.round(d) : null).catch(() => {});
  };
  const ended = () => {
    // Watched to the end: next time it starts from the beginning.
    if (length.current) void saveVideoPositionAction(subAccountId, lessonId, Math.round(length.current), Math.round(length.current)).catch(() => {});
    window.dispatchEvent(new CustomEvent(VIDEO_ENDED, { detail: lessonId }));
    if (complete && !sent.current) {
      sent.current = true;
      void complete().then(() => router.refresh(), () => (sent.current = false));
    }
  };
  const resume = resumeAt && resumeAt > 0 ? resumeAt : 0;
  return (
    <>
      <WrappedPlayer url={url} title={title} startAt={resume || undefined} startLabel={resume ? `Pick up at ${clock(resume)}` : undefined} onProgress={progress} onEnded={ended} />
      {resume ? <p className="px-4 pt-2 text-[13px] text-[var(--muted)]" data-resume-at={resume}>Picks up at {clock(resume)}, where you left off.</p> : null}
    </>
  );
}

/** 65 → "1:05", 3725 → "1:02:05". */
function clock(s: number) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(Math.floor(s % 60)).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Shows its children (the Mark as complete button) once the lesson's video has played to the end. */
export function WatchToEnd({ lessonId, children }: { lessonId: string; children: ReactNode }) {
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail === lessonId) setEnded(true);
    };
    window.addEventListener(VIDEO_ENDED, on);
    return () => window.removeEventListener(VIDEO_ENDED, on);
  }, [lessonId]);
  return ended ? <>{children}</> : <p className="text-sm text-[var(--muted)]" data-watch-to-end>Watch the video to the end to complete this lesson.</p>;
}
