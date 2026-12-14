"use client";

import { videoEmbed } from "@asr/core/course-video";
import { PlayCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { buttonClass } from "@/components/ui";
import { FileVideo } from "@/components/video/file-video";

const REPLAY_EVENT = "asr:onboarding-video";

/**
 * The agency's onboarding explainer over the app (docs/ONBOARDING-REVAMP.md "Onboarding video"): the app is blurred
 * behind it the first time a client of a locked account opens it; "Continue to onboarding" remembers the dismissal
 * (for this person and account) and opens the onboarding form. The Onboarding tab's replay button opens it again.
 */
export function OnboardingVideoOverlay({
  subAccountId,
  url,
  posterUrl,
  initiallyOpen,
  dismiss,
}: {
  subAccountId: string;
  url: string;
  /** The still a video file shows before it plays (null: its first frame). */
  posterUrl?: string | null;
  initiallyOpen: boolean;
  dismiss: (subAccountId: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [pending, start] = useTransition();
  const router = useRouter();
  const button = useRef<HTMLButtonElement>(null);
  const embed = videoEmbed(url);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(REPLAY_EVENT, show);
    return () => window.removeEventListener(REPLAY_EVENT, show);
  }, []);
  useEffect(() => {
    if (!open) return;
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    button.current?.focus();
    return () => {
      document.body.style.overflow = before;
    };
  }, [open]);

  if (!open || !embed || embed.kind === "link") return null;
  const onContinue = () =>
    start(async () => {
      await dismiss(subAccountId).catch(() => undefined);
      setOpen(false);
      router.push(`/s/${subAccountId}/dashboard/onboarding`);
    });
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="onboarding-video-title" data-testid="onboarding-video-overlay" className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-black/40 p-4 backdrop-blur-md">
      <div className="w-full max-w-3xl rounded-2xl border border-line bg-surface p-4 shadow-xl sm:p-6">
        <h2 id="onboarding-video-title" className="text-lg font-semibold text-ink">
          Welcome! Watch this first
        </h2>
        <p className="mt-1 text-sm text-muted">A quick look at how we&apos;ll get you set up. Then fill in your onboarding form to open the rest of the app.</p>
        <div className="mt-4">
          {embed.kind === "iframe" ? (
            <iframe src={embed.src} title="Onboarding video" className="aspect-video w-full rounded-lg border border-line bg-black" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
          ) : (
            <FileVideo src={embed.src} fallback={embed.fallback} poster={posterUrl} title="Onboarding video" className="aspect-video w-full rounded-lg border border-line bg-black" />
          )}
        </div>
        <div className="mt-4 flex justify-center">
          <button ref={button} type="button" onClick={onContinue} disabled={pending} className={buttonClass()}>
            {pending ? "Opening…" : "Continue to onboarding"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Replays the onboarding video (the overlay in the account's layout listens for it). */
export function ReplayOnboardingVideo() {
  return (
    <button type="button" onClick={() => window.dispatchEvent(new Event(REPLAY_EVENT))} className="inline-flex items-center gap-1.5 text-xs font-medium text-brand hover:underline" data-testid="replay-onboarding-video">
      <PlayCircle className="size-3.5" /> Watch the welcome video again
    </button>
  );
}
