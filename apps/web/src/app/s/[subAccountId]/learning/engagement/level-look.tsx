"use client";

import { LEVEL_BADGES, type LevelLook } from "@asr/core/level-badges";
import { useState } from "react";
import { LevelBadge } from "@/app/learn/[subAccountId]/_ui/level-badge";
import { MediaPicker } from "@/components/media-picker";
import { Input } from "@/components/ui";

/** A level's badge in the Levels form: automatic (by its place), one of the ready-made ones, or the team's own image. */
export function LevelBadgeField({ level, total, look }: { level: number; total: number; look: LevelLook | null }) {
  const [badge, setBadge] = useState(look?.badge ?? "");
  const [image, setImage] = useState(look?.badge_image_url ?? "");
  const shown = /^https:\/\/\S+$/.test(image.trim()) ? image.trim() : null;
  const option = (key: string, name: string) => (
    <button
      key={key || "auto"}
      type="button"
      aria-pressed={badge === key && !shown}
      title={name}
      aria-label={name}
      onClick={() => {
        setBadge(key);
        setImage("");
      }}
      className={`flex size-14 items-center justify-center rounded-lg border ${badge === key && !shown ? "border-brand bg-brand/10" : "border-line hover:bg-subtle"}`}
    >
      <LevelBadge level={level} look={{ name, badge: key || null, badge_image_url: null }} total={total} size={46} decorative />
    </button>
  );
  return (
    <fieldset className="min-w-0 sm:col-span-2">
      <legend className="mb-1.5 text-sm font-medium text-ink">Badge</legend>
      <input type="hidden" name={`badge_${level}`} value={badge} />
      <div className="flex flex-wrap items-center gap-4">
        <LevelBadge level={level} look={{ name: look?.name ?? "", badge: badge || null, badge_image_url: shown }} total={total} size={72} decorative />
        <p className="min-w-0 flex-1 text-xs text-muted">Automatic picks one by the level's place, plainest first and the diamond last. Or choose one, or use your own image (square, PNG or WebP with a clear background looks best).</p>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {option("", "Automatic")}
        {LEVEL_BADGES.map((b) => option(b.key, b.name))}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Input name={`badgeImage_${level}`} type="url" value={image} onChange={(e) => setImage(e.target.value)} placeholder="Your own image: pick one or paste an https:// link" aria-label={`Level ${level} badge image`} maxLength={1000} />
        <MediaPicker onPick={setImage} />
      </div>
    </fieldset>
  );
}
