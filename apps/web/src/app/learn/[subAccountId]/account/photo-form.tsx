"use client";

import { ActionForm, SubmitButton, useFormPending } from "@/components/action-form";
import type { ActionState } from "@/lib/actions";
import { Camera, Loader2 } from "lucide-react";
import { useRef } from "react";

/**
 * My profile → Photo (docs/COMMUNITY.md "Members tab"): choosing an image uploads it straight away (the server checks it,
 * crops it to a square and keeps it in the account's media); Remove goes back to initials.
 */
export function PhotoForm({ action, hasPhoto, color }: { action: (s: ActionState, f: FormData) => Promise<ActionState>; hasPhoto: boolean; color: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ActionForm action={action}>
        <input
          ref={input}
          type="file"
          name="photo"
          accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif"
          aria-label="Profile photo"
          data-photo-input
          className="sr-only"
          onChange={(e) => {
            if (e.currentTarget.files?.length) e.currentTarget.form?.requestSubmit();
          }}
        />
        <PickButton onPick={() => input.current?.click()} label={hasPhoto ? "Change photo" : "Upload photo"} color={color} />
      </ActionForm>
      {hasPhoto ? (
        <ActionForm action={action}>
          <input type="hidden" name="remove" value="1" />
          <SubmitButton variant="ghost" size="sm">
            Remove
          </SubmitButton>
        </ActionForm>
      ) : null}
    </div>
  );
}

function PickButton({ onPick, label, color }: { onPick: () => void; label: string; color: string }) {
  const pending = useFormPending();
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={pending}
      data-photo-button
      className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold ring-1 ring-black/15 hover:bg-black/[0.03] disabled:opacity-60"
      style={{ color: "var(--primary-ink)" }}
    >
      {pending ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Camera className="size-4" aria-hidden="true" />}
      {pending ? "Saving…" : label}
    </button>
  );
}
