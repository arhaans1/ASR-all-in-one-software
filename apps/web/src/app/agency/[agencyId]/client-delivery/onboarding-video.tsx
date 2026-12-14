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
export function OnboardingVideoForm({ action, initial, libraryAccountId }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; initial: string | null; libraryAccountId: string | null }) {
  const ref = useRef<HTMLInputElement>(null);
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
      <SubmitButton>Save video</SubmitButton>
    </ActionForm>
  );
}
