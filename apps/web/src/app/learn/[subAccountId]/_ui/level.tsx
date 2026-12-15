import { initials, personColor } from "@/components/person-avatar";
export { PersonAvatar, personColor } from "@/components/person-avatar";

/**
 * A member's initials on their own colour (the same as in the feed), with their level as a small badge (Skool-style).
 * `color` is the business's colour, for the team.
 */
export function Avatar({
  name,
  level,
  color,
  size = "md",
  team = false,
  src,
}: {
  name: string;
  level?: number;
  color: string;
  size?: "md" | "lg" | "xl";
  team?: boolean;
  /** Their profile photo (docs/COMMUNITY.md "Members tab"); initials without one. */
  src?: string | null;
}) {
  const box = size === "xl" ? "size-24 text-3xl" : size === "lg" ? "size-16 text-xl" : "size-11 text-sm";
  const photo = src?.startsWith("https://") ? src : null;
  return (
    <span className={`relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${box}`} style={{ backgroundColor: team ? color : personColor(name) }}>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photo} alt="" data-avatar-photo loading="lazy" decoding="async" className="size-full rounded-full bg-black/[0.04] object-cover" />
      ) : (
        initials(name)
      )}
      {level === undefined ? null : (
        <span className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-[var(--portal-canvas,#fff)] text-[11px] font-bold text-[var(--portal-ink,#000)] ring-1 ring-black/10" aria-label={`Level ${level}`}>
          {level}
        </span>
      )}
    </span>
  );
}
