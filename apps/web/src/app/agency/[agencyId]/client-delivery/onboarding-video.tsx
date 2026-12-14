"use client";

import { useRef } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { fillInput, LibraryPicker } from "@/components/library-picker";
import { Input } from "@/components/ui";
import type { ActionState } from "@/lib/actions";

/**
 * Client delivery → Onboarding video (docs/ONBOARDING-REVAMP.md "Onboarding video"): a link, or a video from the
 * agency's own account's Library (public address, so clients of any account can play it). Empty: no video.
 */
export function OnboardingVideoForm({
  action,
  initial,
  initialPoster,
  libraryAccountId,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  initial: string | null;
  initialPoster: string | null;
  libraryAccountId: string | null;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const posterRef = useRef<HTMLInputElement>(null);
  return (
    <ActionForm action={action} className="space-y-3" successMessage="Saved">
      <label htmlFor="onboarding-video-url" className="block text-sm font-medium text-ink">
        Video link
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input ref={ref} id="onboarding-video-url" name="url" type="url" defaultValue={initial ?? ""} placeholder="https://…" className="min-w-0 flex-1 basis-64" />
        {libraryAccountId ? <LibraryPicker kind="video" subAccountId={libraryAccountId} onPick={(f) => fillInput(ref.current, f.url)} /> : null}
      </div>
      <p className="text-xs text-muted">
        YouTube (unlisted is fine), Vimeo, Loom or Bunny, a Google Drive video shared with anyone who has the link, or a video uploaded to your own account&apos;s Library. Leave it empty for no video.
      </p>
      <label htmlFor="onboarding-video-poster" className="block text-sm font-medium text-ink">
        Poster image <span className="font-normal text-muted">(optional)</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input ref={posterRef} id="onboarding-video-poster" name="poster" type="url" defaultValue={initialPoster ?? ""} placeholder="https://…" className="min-w-0 flex-1 basis-64" />
        {libraryAccountId ? <LibraryPicker kind="image" subAccountId={libraryAccountId} onPick={(f) => fillInput(posterRef.current, f.url)} /> : null}
      </div>
      <p className="text-xs text-muted">Shown before a video file from your Library or Google Drive starts playing. YouTube, Vimeo, Loom and Bunny show their own thumbnail. Leave it empty for the video&apos;s first frame.</p>
      <SubmitButton>Save video</SubmitButton>
    </ActionForm>
  );
}
