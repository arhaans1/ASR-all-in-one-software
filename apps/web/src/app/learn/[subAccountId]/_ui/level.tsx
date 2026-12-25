import type { LevelLook } from "@asr/core/level-badges";
import { initials, personColor } from "@/components/person-avatar";
import { LevelBadge } from "./level-badge";
export { PersonAvatar, personColor } from "@/components/person-avatar";

/**
 * A member's initials on their own colour (the same as in the feed), with their level as a small badge (Skool-style).
 * `color` is the business's colour, for the team. With `levels` (the portal's own), the level shows as its badge.
 */
export function Avatar({
  name,
  level,
  levels,
  color,
  size = "md",
  team = false,
  src,
}: {
  name: string;
  level?: number;
  levels?: LevelLook[];
  color: string;
  size?: "sm" | "md" | "lg" | "xl";
  team?: boolean;
  /** Their profile photo (docs/COMMUNITY.md "Members tab"); initials without one. */
  src?: string | null;
}) {
  const box = size === "xl" ? "size-24 text-3xl" : size === "lg" ? "size-16 text-xl" : size === "sm" ? "size-8 text-[13px]" : "size-11 text-sm";
  const photo = src?.startsWith("https://") ? src : null;
  return (
    <span className={`relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold ${team ? "text-white" : "text-[#fff]"} ${box}`} style={{ backgroundColor: team ? color : personColor(name) }}>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photo} alt="" data-avatar-photo loading="lazy" decoding="async" className="size-full rounded-full bg-black/[0.04] object-cover" />
      ) : (
        initials(name)
      )}
      {level === undefined ? null : levels?.length ? (
        <LevelBadge
          level={level}
          look={levels.find((l) => l.level === level)}
          total={levels.length}
          size={size === "xl" ? 56 : size === "lg" ? 30 : 22}
          className={`absolute ${size === "xl" ? "-right-4 -bottom-3" : "-right-1.5 -bottom-1.5"}`}
        />
      ) : (
        <span className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-[var(--surface,#fff)] text-xs leading-none font-bold text-[var(--portal-ink,#000)] ring-1 ring-black/10" aria-label={`Level ${level}`}>
          {level}
        </span>
      )}
    </span>
  );
}
