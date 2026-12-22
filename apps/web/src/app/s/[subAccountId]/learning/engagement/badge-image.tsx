"use client";

import type { NameBadge } from "@asr/core";
import { useEffect, useRef, useState } from "react";
import { BadgePicture } from "@/app/learn/[subAccountId]/_ui/badge-picture";
import { MediaPicker } from "@/components/media-picker";
import { Button, Input } from "@/components/ui";

/** A badge's picture in its form: pick one from the Library, paste a link, or remove it (then its icon shows). */
export function BadgeImageField({ id, badge }: { id: string; badge: Pick<NameBadge, "icon" | "color" | "image_url"> | null }) {
  const saved = badge?.image_url ?? "";
  const [image, setImage] = useState(saved);
  const input = useRef<HTMLInputElement>(null);
  // "Add a badge" clears its form once saved: the next badge doesn't start with the last one's picture.
  useEffect(() => {
    const form = input.current?.form;
    const reset = () => setImage(saved);
    form?.addEventListener("reset", reset);
    return () => form?.removeEventListener("reset", reset);
  }, [saved]);
  const shown = /^https:\/\/\S+$/.test(image.trim()) ? image.trim() : null;
  return (
    <fieldset className="min-w-0 sm:col-span-2">
      <legend className="mb-1.5 text-sm font-medium text-ink">Picture</legend>
      <div className="flex min-w-0 items-start gap-3">
        <BadgePicture badge={{ icon: badge?.icon ?? null, color: badge?.color ?? "#1f7a5c", image_url: shown }} size={56} />
        <div className="min-w-0 flex-1 space-y-2">
          <Input ref={input} id={`badge-image-${id}`} name="imageUrl" type="url" value={image} onChange={(e) => setImage(e.target.value)} placeholder="Pick one or paste an https:// link" aria-label="Badge picture" maxLength={1000} />
          <div className="flex flex-wrap items-center gap-2">
            <MediaPicker onPick={setImage} />
            {image ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setImage("")}>
                Remove picture
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted">Members see it beside names, on profiles, in the celebration and on the leaderboard. Square, PNG or WebP with a clear background looks best. Without one, the badge&apos;s icon shows.</p>
        </div>
      </div>
    </fieldset>
  );
}
